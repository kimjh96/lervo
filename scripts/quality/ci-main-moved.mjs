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
//           the next held head.
//           A pull request whose base changed with no run since is held the same way (below).
//   sweep   On a schedule and a dispatch, first holds each open pull request into `main` whose base
//           changed with no Code quality run since, as GitHub's `edited` event for it can be
//           missing (pli_57ba1bc5). Then, also after `hold`, it reruns the run that the newest open hold
//           of each open head names, once that run ended with the hold open, a few heads at a
//           time (ADR-0971), or fails the holds when GitHub will not run
//           it again. A draft waits until it is ready. A run whose pull request moved to another head is
//           not rerun: the rerun would cancel the run of the current head.
//           Neither is one beside another queued or running run of its head (ADR-0899). A run still
//           going on a `main` older than the hold's is cancelled when its head passed before, and
//           rerun in its turn (ADR-0997).
import { appendFileSync } from "node:fs";

import {
  affectedPullRequests,
  attemptName,
  changedPaths,
  comparedPaths,
  everyPullRequestReason,
  isRevision,
  settleDecision,
} from "./lib/ci-main-moved.mjs";
import {
  BudgetSpentError,
  allPages,
  githubApi,
  readCoreBudget,
  retryTransient,
} from "./lib/ci-github-rest.mjs";
import { holdBaseChanges } from "./lib/ci-main-moved-base-changes.mjs";
import { holdOne, lazySettleSince } from "./lib/ci-main-moved-hold-one.mjs";
import { completeHold, holdSummary, holdsOf, openHold } from "./lib/ci-main-moved-holds.mjs";
import { changedListEntries } from "./lib/ci-main-moved-list-inputs.mjs";
import { MAIN_MOVED_WORKFLOW, openPullRequest, sweep } from "./lib/ci-main-moved-sweep.mjs";
import { GITHUB_API_RELEASE_RESERVE, spendableGitHubApi } from "./lib/github-api-budget.mjs";

export { sweep };

/**
 * The paths the pull request at `head` changes against `main`, or null when GitHub may not list
 * them all or a read fails. A pull request's own file list compares with the base GitHub recorded
 * for it, so after a merge of `main` into the branch it also names files only `main` changed.
 */
async function pullRequestFiles(api, repository, main, head) {
  try {
    return comparedPaths(await api(`repos/${repository}/compare/${main}...${head}`));
  } catch (error) {
    if (error instanceof BudgetSpentError) throw error;
    return null;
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
        log(
          `::error::The budget ran out, so these keep their older check on ${after}: ${unheld.join(", ")}. Run this job again once the budget is back`,
        );
        throw error;
      }
      log(
        `::error::#${number}: ${head} is not held on ${after} and keeps its older check (${error.message}). Run this job again to hold it`,
      );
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
      changed = changedPaths(await api(`repos/${repository}/compare/${before}...${after}`));
    } catch (error) {
      if (error instanceof BudgetSpentError) throw error;
      log(`What ${before}...${after} changed could not be read (${error.message}); holding all`);
    }
  }
  // Without this list no head is held, so a transient failure is tried again.
  const open = await allPages(
    retryTransient(api, { sleep }),
    `repos/${repository}/pulls?state=open&base=main`,
  );
  const listed = await changedListEntries({ api, repository, before, after, changed, log });
  // A shared input or unknown change holds every pull request, so their files are not read.
  const needFiles = everyPullRequestReason({ changed, listed }) === null;
  const pullRequests = [];
  for (const pullRequest of open.map(openPullRequest)) {
    pullRequests.push({
      ...pullRequest,
      files: needFiles ? await pullRequestFiles(api, repository, after, pullRequest.head) : [],
    });
  }
  const affected = affectedPullRequests({ changed, listed, pullRequests }).filter((pullRequest) =>
    isRevision(pullRequest.head),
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

/** Asks for a sweep. The holds name their runs, so a failed request only delays it to the next one. */
async function requestSweep(api, repository, log) {
  try {
    await api(`repos/${repository}/actions/workflows/${MAIN_MOVED_WORKFLOW}/dispatches`, {
      method: "POST",
      body: { ref: "main" },
    });
  } catch (error) {
    log(`::warning::The sweep was not dispatched (${error.message}); the next one covers it`);
  }
}

/**
 * The verification job's step: settles or reruns for the holds of `headSha`. It never throws. A
 * call that still fails after its retries returns `failed`, and the step then fails the job, so the
 * job's own check run cannot admit the merge on a head whose holds were not read or opened again.
 */
export async function settle({
  api: givenApi,
  repository,
  headSha,
  testedBase,
  verification,
  superseded,
  runId,
  runAttempt = "1",
  runUrl,
  sleep,
  log = console.log,
}) {
  const api = retryTransient(givenApi, { sleep });
  try {
    if (!isRevision(headSha)) throw new Error("ci_main_moved_head_invalid");
    const holds = await holdsOf(api, repository, headSha);
    const covered = new Map();
    for (const hold of holds) {
      const mainSha = hold.external_id;
      if (!isRevision(mainSha) || !isRevision(testedBase)) covered.set(hold.id, null);
      else if (mainSha === testedBase) covered.set(hold.id, true);
      else {
        try {
          const { status } = await api(`repos/${repository}/compare/${mainSha}...${testedBase}`);
          covered.set(
            hold.id,
            ["ahead", "identical"].includes(status) ? true : status ? false : null,
          );
        } catch (error) {
          log(`::warning::Could not compare ${mainSha} with the tested base: ${error.message}`);
          covered.set(hold.id, null);
        }
      }
    }
    const untested = !isRevision(testedBase);
    const decision = settleDecision({
      holds,
      covered,
      verification,
      superseded,
      untested,
      attempt: attemptName(runId, runAttempt),
    });
    if (decision.action === "cancelled") {
      // No dispatch: whoever cancelled may have wanted the runners free, so the scheduled sweep
      // reruns this run later.
      await openHold(api, repository, {
        headSha,
        mainSha: decision.reopen.external_id,
        runUrl,
        summary: decision.rerun
          ? "Code quality was cancelled before it gave a verdict, as when a person cancels runs to free runners. This hold stays open and the sweep runs this run again (ADR-0786, ADR-0802)."
          : "Code quality was cancelled before it gave a verdict again, after a rerun for an earlier cancel. A job past its time limit also ends cancelled, so nothing reruns this hold on its own: push or run Code quality again (ADR-0786, ADR-0802).",
        rerunId: decision.rerun ? runId : null,
        cancelled: true,
      });
      log(
        `A run cancelled before its verdict left the holds on ${headSha} open; ${decision.rerun ? "the sweep reruns this run" : "nothing reruns it on its own"}`,
      );
    } else if (decision.action === "gave_way") {
      await openHold(api, repository, {
        headSha,
        mainSha: decision.reopen.external_id,
        runUrl,
        summary: `This run was cancelled because it tested this head on a \`main\` older than ${decision.reopen.external_id}, so its pass could not admit the merge. The sweep runs it again on current \`main\` in its turn (ADR-0997).`,
        rerunId: runId,
      });
      await requestSweep(api, repository, log);
      log(`This run gave way to a newer main on ${headSha}; the sweep reruns it`);
    } else if (decision.reopen) {
      // A rerun hold names this run, so the sweep reruns it once it ends; an unknown one names
      // none, since a rerun would read the same unreadable base again.
      const mainSha = decision.reopen.external_id;
      const unread = untested
        ? `This run (${verification}) tested this head on no \`main\`, so not on \`main\` at ${mainSha}.`
        : `Whether \`main\` at ${testedBase} contains ${mainSha} could not be read.`;
      await openHold(api, repository, {
        headSha,
        mainSha,
        runUrl,
        summary:
          decision.action === "rerun"
            ? `Code quality tested this head on \`main\` at ${testedBase}, which does not contain ${mainSha}, so it runs again (ADR-0786).`
            : `${unread} Run Code quality again to verify this head on current \`main\` (ADR-0786).`,
        rerunId: decision.action === "rerun" ? runId : null,
      });
    }
    if (decision.action === "rerun") {
      await requestSweep(api, repository, log);
      log(`A hold on ${headSha} is for a newer main than ${testedBase}; the sweep reruns this run`);
    } else if (decision.action === "unknown") {
      log(
        `::warning::A hold on ${headSha} stays open: its main commit or the tested base is unreadable`,
      );
    } else if (decision.action === "untested") {
      for (const hold of decision.holds) {
        await completeHold(api, repository, hold, {
          conclusion: decision.conclusion,
          runUrl,
          summary: `Code quality failed before it chose a \`main\` to test this head on, as when the head does not merge cleanly into \`main\`; the run's plan job names the cause. So this hold for \`main\` at ${hold.external_id} fails: push to this pull request to verify it on current \`main\`, or run Code quality again when the plan failed for a transient reason (ADR-0786).`,
        });
      }
      log(`Failed ${decision.holds.length} of ${holds.length} holds on ${headSha}: no tested base`);
      await requestSweep(api, repository, log);
    } else if (decision.action === "settle") {
      for (const hold of decision.holds) {
        await completeHold(api, repository, hold, {
          conclusion: decision.conclusion,
          runUrl,
          summary: `Code quality verified this head on \`main\` at ${testedBase}, which contains ${hold.external_id}: ${verification}.`,
        });
      }
      log(
        `Settled ${decision.holds.length} of ${holds.length} holds on ${headSha}: ${decision.conclusion}`,
      );
      await requestSweep(api, repository, log);
    }
    return decision.action;
  } catch (error) {
    log(`::error::Holds on ${headSha} were not settled, so this job fails: ${error.message}`);
    return "failed";
  }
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
