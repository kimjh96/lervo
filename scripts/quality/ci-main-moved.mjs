#!/usr/bin/env node
// Verifies open pull requests again when `main` changes what they touch (ADR-0786). `main` is not
// strict, so a pass on an older base admits the merge: on 2026-12-08 #1391 passed with ADR-0742 at
// 16,372 bytes, e6831f286 then added 126 bytes to the same file on `main`, and the merge left
// `main` red at 16,498 bytes. Nothing here pushes to a head, so no approval goes stale.
//
//   hold    On a push to `main`: reruns the finished Code quality run of each open pull request
//           head the push can turn red, or asks `wait` to rerun one whose verification job already
//           started, then opens the required check on that head as in progress. A run whose
//           verification job has not started settles the hold itself. A head its pull request has
//           left since it was listed is neither rerun nor held.
//   settle  In Code quality's verification job: completes the holds the tested base covers with
//           this run's verdict. Otherwise it opens the hold again, newer than the job's own check
//           run, and asks `wait` to rerun the run when the tested base lacks the hold's `main`.
//           A failed run whose plan chose no base, as for a head that conflicts with `main`,
//           fails the holds. When a call still fails after its retries, it fails the job instead
//           of admitting it.
//   wait    Dispatched with a run id: waits for that run to end, then reruns it when a hold of its
//           head is still open, or fails the holds when GitHub will not run it again. A run whose
//           pull request moved to another head is not rerun: the rerun would cancel the run of
//           the current head.
import { appendFileSync } from "node:fs";

import {
  PULL_REQUEST_FILE_LIMIT,
  affectedPullRequests,
  changedPaths,
  headSuperseded,
  isRevision,
  newestPullRequestRun,
  runPredatesSettle,
  settleDecision,
  sharedInput,
  verificationMayHaveSettled,
  waitDecision,
} from "./lib/ci-main-moved.mjs";
import {
  BudgetSpentError,
  allPages,
  githubApi,
  readCoreBudget,
  retryTransient,
} from "./lib/ci-github-rest.mjs";
import {
  completeHold,
  holdSummary,
  holdsOf,
  openHold,
  refuseHolds,
} from "./lib/ci-main-moved-holds.mjs";
import { GITHUB_API_RELEASE_RESERVE, spendableGitHubApi } from "./lib/github-api-budget.mjs";

const CODE_QUALITY_WORKFLOW = "code-quality.yml";
const MAIN_MOVED_WORKFLOW = "code-quality-main-moved.yml";
const RERUNNABLE_WORKFLOWS = [CODE_QUALITY_WORKFLOW, "code-quality-base-change.yml"];
// A Code quality pull request run took 8 to 25 minutes on 2026-12-07, plus its wait for a runner.
// One read a minute keeps a wait under 65 calls.
const WAIT_TIMEOUT_MS = 60 * 60_000;
const WAIT_POLL_MS = 60_000;

/** The paths a pull request changes, or null when GitHub may not list them all or a read fails. */
async function pullRequestFiles(api, repository, number) {
  try {
    const files = await allPages(api, `repos/${repository}/pulls/${number}/files`, undefined, {
      pageLimit: PULL_REQUEST_FILE_LIMIT / 100,
    });
    if (files.length >= PULL_REQUEST_FILE_LIMIT) return null;
    return files.flatMap((file) => [file.filename, file.previous_filename].filter(Boolean));
  } catch (error) {
    if (error instanceof BudgetSpentError) throw error;
    return null;
  }
}

async function dispatchWait(api, repository, runId) {
  await api(`repos/${repository}/actions/workflows/${MAIN_MOVED_WORKFLOW}/dispatches`, {
    method: "POST",
    body: { ref: "main", inputs: { run_id: String(runId) } },
  });
}

/** Starts or schedules the verification of `run`; returns who settles the hold. */
async function verifyAgain({ api, repository, run, jobs, totalCount, log }) {
  if (run.status === "completed") {
    try {
      await api(`repos/${repository}/actions/runs/${run.id}/rerun`, { method: "POST" });
      return "rerun";
    } catch (error) {
      if (error instanceof BudgetSpentError) throw error;
      // Another rerun may have started it already; the wait reruns it once it ends, if needed.
      log(`rerun of ${run.id} refused (${error.message}); waiting instead`);
      await dispatchWait(api, repository, run.id);
      return "wait";
    }
  }
  if (!verificationMayHaveSettled(run, jobs, totalCount)) return "pending";
  await dispatchWait(api, repository, run.id);
  return "wait";
}

/**
 * Holds one affected pull request head. The rerun or wait is asked for first and the hold opened
 * last, so a budget or call that ends between them never leaves a hold nothing settles: a rerun
 * alone still verifies the head on the new `main`. The hold comes milliseconds later, while the
 * rerun's plan or the running verification job takes minutes to reach the settle step.
 */
async function holdOne({ api, repository, after, runUrl, pullRequest, settleSince, log }) {
  const headSha = pullRequest.head;
  const { workflow_runs: runs } = await api(
    `repos/${repository}/actions/workflows/${CODE_QUALITY_WORKFLOW}/runs?event=pull_request&head_sha=${headSha}&per_page=20`,
  );
  const run = newestPullRequestRun(runs, headSha);
  if (!run) {
    log(`#${pullRequest.number}: no Code quality pull request run to verify ${headSha}; not held`);
    return "unheld";
  }
  // A push moved the pull request after it was listed. Its new head's own run started after this
  // push to `main`, so it tests the new `main`; a rerun here would cancel that run.
  if (headSuperseded(run)) {
    log(`#${pullRequest.number}: moved past ${headSha} since it was listed; not held`);
    return "superseded";
  }
  const { jobs, total_count: totalCount } = await api(
    `repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`,
  );
  if (runPredatesSettle({ run, jobs, settleSince })) {
    log(`#${pullRequest.number}: run ${run.id} predates ADR-0786 and settles nothing; not held`);
    return "predates";
  }
  const outcome = await verifyAgain({ api, repository, run, jobs, totalCount, log });
  await openHold(api, repository, {
    headSha,
    mainSha: after,
    runUrl,
    summary: holdSummary(pullRequest, after),
  });
  log(`#${pullRequest.number}: held ${headSha}; run ${run.id}: ${outcome}`);
  return outcome;
}

/** The push step: holds every open pull request the push can turn red. */
export async function hold({ api, repository, before, after, runUrl, log = console.log }) {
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
  const open = await allPages(api, `repos/${repository}/pulls?state=open&base=main`);
  // A shared input or unknown change holds every pull request, so their files are not read.
  const needFiles = changed !== null && !changed.some(sharedInput);
  const pullRequests = [];
  for (const pullRequest of open) {
    pullRequests.push({
      number: pullRequest.number,
      head: pullRequest.head?.sha,
      files: needFiles ? await pullRequestFiles(api, repository, pullRequest.number) : [],
    });
  }
  const affected = affectedPullRequests({ changed, pullRequests }).filter((pullRequest) =>
    isRevision(pullRequest.head),
  );
  log(`${open.length} open pull requests; ${affected.length} affected by ${after}`);
  if (affected.length === 0) return [];
  let settleSince = null;
  try {
    ({ created_at: settleSince } = await api(
      `repos/${repository}/actions/workflows/${MAIN_MOVED_WORKFLOW}`,
    ));
  } catch (error) {
    if (error instanceof BudgetSpentError) throw error;
    log(`When ${MAIN_MOVED_WORKFLOW} began could not be read (${error.message})`);
  }
  const outcomes = [];
  for (const pullRequest of affected) {
    outcomes.push({
      number: pullRequest.number,
      reason: pullRequest.reason,
      outcome: await holdOne({ api, repository, after, runUrl, pullRequest, settleSince, log }),
    });
  }
  return outcomes;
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
    const decision = settleDecision({ holds, covered, verification, superseded, untested });
    if (decision.reopen) {
      // Opened before the wait is asked for: if the dispatch fails, the head stays blocked rather
      // than admitted on this job's verdict for a base without the hold's `main`.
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
      });
    }
    if (decision.action === "rerun") {
      await dispatchWait(api, repository, runId);
      log(`A hold on ${headSha} is for a newer main than ${testedBase}; this run runs again`);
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
    }
    return decision.action;
  } catch (error) {
    log(`::error::Holds on ${headSha} were not settled, so this job fails: ${error.message}`);
    return "failed";
  }
}

/** The dispatched step: waits for run `runId` to end, then reruns it when a hold stays open. */
export async function wait({
  api,
  repository,
  runId,
  timeoutMs = WAIT_TIMEOUT_MS,
  pollMs = WAIT_POLL_MS,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  now = () => Date.now(),
  log = console.log,
}) {
  if (!/^[1-9][0-9]*$/u.test(String(runId ?? ""))) throw new Error("ci_main_moved_run_invalid");
  const deadline = now() + timeoutMs;
  for (;;) {
    const run = await api(`repos/${repository}/actions/runs/${runId}`);
    // A base-change run calls Code quality, whose settle step then names the caller's run.
    const workflow = String(run.path ?? "")
      .split("/")
      .pop();
    if (!RERUNNABLE_WORKFLOWS.includes(workflow) || run.event !== "pull_request")
      throw new Error(`ci_main_moved_run_unexpected: ${run.path} ${run.event}`);
    if (run.status === "completed") {
      // The holds on a replaced head block nothing; the current head's own run settles its holds.
      if (headSuperseded(run)) {
        log(
          `Run ${runId} tested ${run.head_sha}, which no open pull request carries now; not rerun`,
        );
        return "superseded";
      }
      const holds = await holdsOf(api, repository, run.head_sha);
      if (waitDecision(holds) === "settled") {
        log(`Run ${runId} settled every hold of ${run.head_sha}`);
        return "settled";
      }
      try {
        await api(`repos/${repository}/actions/runs/${runId}/rerun`, { method: "POST" });
        log(`Run ${runId} ended with a hold of ${run.head_sha} open; reran it`);
        return "rerun";
      } catch (error) {
        if (error instanceof BudgetSpentError) throw error;
        // A rerun someone else started is refused too; that run settles the holds when it ends.
        const again = await api(`repos/${repository}/actions/runs/${runId}`);
        if (again.status === "completed") {
          await refuseHolds(api, repository, holds, error.message);
          log(`::warning::Run ${runId} cannot run again (${error.message}); its holds failed`);
          return "refused";
        }
        log(`Run ${runId} runs again elsewhere; waiting for it`);
      }
    }
    if (now() >= deadline)
      throw new Error(`ci_main_moved_wait_timeout: run ${runId} ${run.status}`);
    await sleep(pollMs);
  }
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
      runUrl,
    });
    // A failed step fails the job's own check run, which then refuses the merge (ADR-0786).
    if (action === "failed") process.exitCode = 1;
    // A hold this step opened again stays open past the job, so the base-change caller, which
    // publishes the job's verdict as the required check, must not publish it as a pass.
    if (["rerun", "unknown"].includes(action) && process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, "hold-open=true\n");
    return;
  }
  // Both stop before the release reserve (ADR-0718); `settle` runs in a pull request's own job.
  const limit = spendableGitHubApi(await readCoreBudget(githubApi()), GITHUB_API_RELEASE_RESERVE);
  if (mode === "wait") {
    await wait({ api: githubApi({ limit }), repository, runId: process.env.RUN_ID });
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
  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = outcomes.map(
      ({ number, reason, outcome }) => `| #${number} | ${reason} | ${outcome} |`,
    );
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      ["| Pull request | Reason | Outcome |", "| --- | --- | --- |", ...lines, ""].join("\n"),
    );
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
