#!/usr/bin/env node
// Verifies open pull requests again when `main` changes what they touch (ADR-0786). `main` is not
// strict, so a pass on an older base admits the merge: on 2026-12-08 #1391 passed with ADR-0742 at
// 16,372 bytes, e6831f286 then added 126 bytes to the same file on `main`, and the merge left
// `main` red at 16,498 bytes. Nothing here pushes to a head, so no approval goes stale. Nothing
// here waits for a run either: a run that must run again once it ends is named in its hold, and the
// sweep reruns it after it ended (ADR-0802).
//
//   hold    On a push to `main`: opens the required check on each open pull request head the push
//           can turn red as in progress, naming the head's Code quality run. A run still going
//           settles the hold itself or leaves it to the sweep. A head its pull request has left
//           since it was listed is not held. Then it sweeps every open head.
//   settle  In Code quality's verification job: completes the holds the tested base covers with
//           this run's verdict. Otherwise it opens the hold again, newer than the job's own check
//           run, naming this run when the tested base lacks the hold's `main`, and asks for a sweep.
//           A failed run whose plan chose no base, as for a head that conflicts with `main`,
//           fails the holds. When a call still fails after its retries, it fails the job instead
//           of admitting it. A verdict on a held head also asks for a sweep, as it makes room for
//           the next held head. The verdict on a held head is also its commit status (ADR-1000).
//           A pull request whose base changed with no run since is held the same way (below).
//   sweep   On a schedule and a dispatch, first holds each open pull request into `main` whose base
//           changed with no Code quality run since, as GitHub's `edited` event for it can be
//           missing (pli_57ba1bc5). Then, also after `hold`, it reruns the run that the newest open hold
//           of each open head names, once that run ended with the hold open, a few heads at a
//           time (ADR-0971), or fails the holds when GitHub will not run
//           it again. A draft waits until it is ready. A run whose pull request moved to another head is
//           not rerun: nobody merges the commit it would verify.
//           Neither is one beside another queued or running run of its head (ADR-0899). A run still
//           going on a `main` older than the hold's is cancelled when its head passed before, and
//           rerun in its turn (ADR-0997). It also brings each held head's commit status in line
//           with its holds: a hold alone stops refusing the merge once its workflow runs there
//           again (ADR-1000).
//   report  After a dispatched run: writes its verdict as the commit status of the commit it
//           verified, or `pending` while a hold is open there (ADR-1000).
import { appendFileSync } from "node:fs";

import {
  MAIN_BRANCH,
  affectedPullRequests,
  everyPullRequestReason,
  isRevision,
} from "./lib/ci-main-moved.mjs";
import { readComparison } from "./lib/ci-compared-paths.mjs";
import {
  BudgetSpentError,
  allPages,
  githubApi,
  readCoreBudget,
  retryTransient,
} from "./lib/ci-github-rest.mjs";
import { adeReleasePaths } from "./lib/ci-main-moved-ade-release.mjs";
import { holdBaseChanges } from "./lib/ci-main-moved-base-changes.mjs";
import { holdOne, lazySettleSince } from "./lib/ci-main-moved-hold-one.mjs";
import { settle } from "./lib/ci-main-moved-settle.mjs";
import { reportVerdict } from "./lib/ci-main-moved-gate.mjs";
import { holdSummary } from "./lib/ci-main-moved-holds.mjs";
import { changedListEntries, pullRequestListEntries } from "./lib/ci-main-moved-list-inputs.mjs";
import { notice } from "./lib/ci-main-moved-notices.mjs";
import { openPullRequest, sweep } from "./lib/ci-main-moved-sweep.mjs";
import { GITHUB_API_RELEASE_RESERVE, spendableGitHubApi } from "./lib/github-api-budget.mjs";

export { settle, sweep };

/**
 * The paths the pull request at `head` changes against `main`, or null when they cannot all be
 * read, and the merge base they are compared with. A pull request's own file list compares with the
 * base GitHub recorded for it, so after a merge of `main` into the branch it also names files only
 * `main` changed.
 */
async function pullRequestFiles({ api, repository, main, pullRequest: { number, head }, log }) {
  try {
    const { files, mergeBase } = await readComparison({ api, repository, base: main, head });
    return { files, mergeBase };
  } catch (error) {
    if (error instanceof BudgetSpentError) throw error;
    log(`What #${number} changes could not be read (${error.message}); holding it`);
    return { files: null };
  }
}

/**
 * Holds each affected head. A head whose call still fails after its retries is named and has the
 * outcome `error`, which fails the job, and the others go on. A spent budget stops here, because
 * no call is left for any head, and names every head it leaves unheld (ADR-0899).
 */
async function holdAffected({ api, repository, after, runUrl, affected, settleSince, sleep, log }) {
  const outcomes = [];
  for (const [index, pullRequest] of affected.entries()) {
    const { number, reason, head } = pullRequest;
    let outcome;
    try {
      outcome = await holdOne({
        api,
        repository,
        after,
        runUrl,
        pullRequest,
        summary: holdSummary(pullRequest, after),
        settleSince: await settleSince(),
        sleep,
        log,
      });
    } catch (error) {
      if (error instanceof BudgetSpentError) {
        const unheld = affected.slice(index).map((left) => `#${left.number} ${left.head}`);
        log(notice("budgetSpent", { after, unheld }));
        throw error;
      }
      log(notice("headUnheld", { number, head, after, cause: error.message }));
      outcome = "error";
    }
    outcomes.push({ number, reason, outcome });
  }
  return outcomes;
}

/**
 * The push step: holds every open pull request the push can turn red, then sweeps every open head,
 * so a run that ended while no sweep ran is rerun now. The sweep's outcomes are logged, not
 * returned, and a head it cannot read only warns, since the holds are already open; a spent budget
 * still fails the job (ADR-0718).
 */
export async function hold({ api, repository, before, after, runUrl, sleep, log = console.log }) {
  if (!isRevision(after)) throw new Error("ci_main_moved_after_invalid");
  let changed = null;
  if (isRevision(before) && !/^0+$/u.test(before)) {
    try {
      const push = await readComparison({ api, repository, base: before, head: after });
      if (push.status !== "ahead") throw new Error(`push_not_ahead: ${push.status}`);
      changed = push.files;
    } catch (error) {
      if (error instanceof BudgetSpentError) throw error;
      log(`What ${before}...${after} changed could not be read (${error.message}); holding all`);
    }
  }
  // Without this list no head is held, so a transient failure is tried again.
  const open = await allPages(
    retryTransient(api, { sleep }),
    `repos/${repository}/pulls?state=open&base=${MAIN_BRANCH}`,
  );
  const listed = await changedListEntries({ api, repository, before, after, changed, log });
  // A shared input or unknown change holds every pull request, so their files are not read.
  const needFiles = everyPullRequestReason({ changed, listed }) === null;
  const released = needFiles
    ? await adeReleasePaths({ api, repository, before, after, changed, log })
    : [];
  const pullRequests = [];
  for (const listedPullRequest of open.map(openPullRequest)) {
    const compared = needFiles
      ? await pullRequestFiles({
          api,
          repository,
          main: after,
          pullRequest: listedPullRequest,
          log,
        })
      : { files: [] };
    const pullRequest = { ...listedPullRequest, ...compared };
    const entries = await pullRequestListEntries({ api, repository, listed, pullRequest, log });
    pullRequests.push({ ...pullRequest, entries });
  }
  const affected = affectedPullRequests({ changed, listed, released, pullRequests }).filter(
    (pullRequest) => isRevision(pullRequest.head),
  );
  log(`${open.length} open pull requests; ${affected.length} affected by ${after}`);
  const settleSince = lazySettleSince(api, repository, log);
  const outcomes = await holdAffected({
    api,
    repository,
    after,
    runUrl,
    affected,
    settleSince,
    sleep,
    log,
  });
  const skip = new Set(affected.map(({ number }) => number));
  outcomes.push(
    ...(await holdBaseChanges({ api, repository, runUrl, skip, settleSince, sleep, log })),
  );
  await sweep({ api, repository, pullRequests, sleep, log });
  return outcomes;
}
function writeSummary(header, rows) {
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    [header, header.replace(/[^|]+/gu, " --- "), ...rows, ""].join("\n"),
  );
}

async function main() {
  const mode = process.argv[2];
  const repository = process.env.GITHUB_REPOSITORY;
  const runUrl = process.env.RUN_URL;
  if (mode === "settle") {
    const action = await settle({
      api: githubApi(),
      repository,
      headSha: process.env.HEAD_SHA,
      testedBase: process.env.TESTED_BASE,
      verification: process.env.VERIFICATION,
      superseded: process.env.SUPERSEDED ?? "",
      runId: process.env.GITHUB_RUN_ID,
      runAttempt: process.env.GITHUB_RUN_ATTEMPT,
      runUrl,
    });
    // A failed step fails the job's own check run, which then refuses the merge (ADR-0786).
    if (action === "failed") process.exitCode = 1;
    // A hold this step opened again stays open past the job, so the base-change caller, which
    // publishes the job's verdict as the required check, must not publish it as a pass.
    if (["rerun", "unknown", "cancelled", "gave_way"].includes(action) && process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, "hold-open=true\n");
    return;
  }
  if (mode === "report") {
    const reported = await reportVerdict({
      api: githubApi(),
      repository,
      headSha: process.env.EXPECTED_SHA,
      verification: process.env.VERIFICATION,
      runId: process.env.GITHUB_RUN_ID,
      runUrl,
    });
    if (!reported) process.exitCode = 1;
    return;
  }
  // Both stop before the release reserve (ADR-0718); `settle` runs in a pull request's own job.
  const limit = spendableGitHubApi(await readCoreBudget(githubApi()), GITHUB_API_RELEASE_RESERVE);
  if (mode === "sweep") {
    const api = githubApi({ limit });
    const held = await holdBaseChanges({ api, repository, runUrl });
    const swept = await sweep({ api, repository });
    writeSummary(
      "| Pull request | Reason | Outcome |",
      held.map(({ number, reason, outcome }) => `| #${number} | ${reason} | ${outcome} |`),
    );
    writeSummary(
      "| Pull request | Sweep |",
      swept.map(({ number, outcome }) => `| #${number} | ${outcome} |`),
    );
    // A head the sweep could not read may hold a run nobody reruns; the failed run shows it.
    if ([...held, ...swept].some(({ outcome }) => outcome === "error")) process.exitCode = 1;
    return;
  }
  if (mode !== "hold") throw new Error("ci_main_moved_mode");
  const outcomes = await hold({
    api: githubApi({ limit }),
    repository,
    before: process.env.BEFORE,
    after: process.env.AFTER,
    runUrl,
  });
  writeSummary(
    "| Pull request | Reason | Outcome |",
    outcomes.map(({ number, reason, outcome }) => `| #${number} | ${reason} | ${outcome} |`),
  );
  if (outcomes.some(({ outcome }) => outcome === "error")) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
