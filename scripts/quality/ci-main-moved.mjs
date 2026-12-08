#!/usr/bin/env node
// Verifies open pull requests again when `main` changes what they touch (ADR-0786). `main` is not
// strict, so a pass on an older base admits the merge: on 2026-12-08 #1391 passed with ADR-0742 at
// 16,372 bytes, e6831f286 then added 126 bytes to the same file on `main`, and the merge left
// `main` red at 16,498 bytes. Nothing here pushes to a head, so no approval goes stale.
//
//   hold    On a push to `main`: opens the required check as in progress on each open pull
//           request head the push can turn red, then reruns that head's finished Code quality run,
//           or asks `wait` to rerun one that is still running.
//   settle  In Code quality's verification job: completes the holds the tested base covers with
//           this run's verdict, or asks `wait` to rerun the run. It never fails the job.
//   wait    Dispatched with a run id: waits for that run to end, then reruns it when a hold of its
//           head is still open.
import { appendFileSync } from "node:fs";

import {
  MAIN_MOVED_HOLD_TITLE,
  PULL_REQUEST_FILE_LIMIT,
  REQUIRED_CHECK,
  affectedPullRequests,
  changedPaths,
  isRevision,
  mainMovedHolds,
  newestPullRequestRun,
  runPredatesSettle,
  settleDecision,
  sharedInput,
  verificationMayHaveSettled,
  waitDecision,
} from "./lib/ci-main-moved.mjs";
import { BudgetSpentError, allPages, githubApi, readCoreBudget } from "./lib/ci-github-rest.mjs";
import { GITHUB_API_RELEASE_RESERVE, spendableGitHubApi } from "./lib/github-api-budget.mjs";

const CODE_QUALITY_WORKFLOW = "code-quality.yml";
const MAIN_MOVED_WORKFLOW = "code-quality-main-moved.yml";
const RERUNNABLE_WORKFLOWS = [CODE_QUALITY_WORKFLOW, "code-quality-base-change.yml"];
// A Code quality pull request run took 8 to 25 minutes on 2026-12-07, plus its wait for a runner.
const WAIT_TIMEOUT_MS = 60 * 60_000;
const WAIT_POLL_MS = 30_000;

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

/** The holds on `headSha`, every attempt included. */
async function holdsOf(api, repository, headSha) {
  const { check_runs: checkRuns } = await api(
    `repos/${repository}/commits/${headSha}/check-runs?check_name=${encodeURIComponent(REQUIRED_CHECK)}&filter=all&per_page=100`,
  );
  return mainMovedHolds(checkRuns);
}

async function dispatchWait(api, repository, runId) {
  await api(`repos/${repository}/actions/workflows/${MAIN_MOVED_WORKFLOW}/dispatches`, {
    method: "POST",
    body: { ref: "main", inputs: { run_id: String(runId) } },
  });
}

function holdSummary(pullRequest, after) {
  // Only a `same_path` pull request carries `overlap`, so each reason builds its own text.
  const why = {
    same_path: () =>
      `This pull request and \`main\` at ${after} both changed:\n\n${pullRequest.overlap
        .slice(0, 20)
        .map((path) => `- \`${path}\``)
        .join("\n")}`,
    shared_input: () => `\`main\` at ${after} changed a file every verification reads.`,
    changes_unknown: () => `What \`main\` at ${after} changed could not be read.`,
    files_unknown: () => "What this pull request changes could not be read.",
  }[pullRequest.reason]();
  return `${why}\n\nCode quality verifies this head again on the new \`main\` (ADR-0786).`;
}

/** Holds one affected pull request head and starts or schedules its verification. */
async function holdOne({ api, repository, after, runUrl, pullRequest, settleSince, log }) {
  const headSha = pullRequest.head;
  const { workflow_runs: runs } = await api(
    `repos/${repository}/actions/workflows/${CODE_QUALITY_WORKFLOW}/runs?event=pull_request&head_sha=${headSha}&per_page=20`,
  );
  const newest = newestPullRequestRun(runs, headSha);
  if (!newest) {
    log(`#${pullRequest.number}: no Code quality pull request run to verify ${headSha}; not held`);
    return "unheld";
  }
  const { jobs: startJobs } = await api(
    `repos/${repository}/actions/runs/${newest.id}/jobs?per_page=100`,
  );
  if (runPredatesSettle({ run: newest, jobs: startJobs, settleSince })) {
    log(`#${pullRequest.number}: run ${newest.id} predates ADR-0786 and settles nothing; not held`);
    return "predates";
  }
  await api(`repos/${repository}/check-runs`, {
    method: "POST",
    body: {
      name: REQUIRED_CHECK,
      head_sha: headSha,
      status: "in_progress",
      external_id: after,
      details_url: runUrl,
      output: { title: MAIN_MOVED_HOLD_TITLE, summary: holdSummary(pullRequest, after) },
    },
  });
  // Read the run only after the hold exists: a verification job that starts later sees the hold.
  const run = await api(`repos/${repository}/actions/runs/${newest.id}`);
  if (run.status === "completed") {
    try {
      await api(`repos/${repository}/actions/runs/${run.id}/rerun`, { method: "POST" });
      log(`#${pullRequest.number}: held ${headSha} and reran run ${run.id}`);
      return "rerun";
    } catch (error) {
      if (error instanceof BudgetSpentError) throw error;
      // Another rerun may have started it already; the wait reruns it once it ends, if needed.
      log(`#${pullRequest.number}: rerun of ${run.id} refused (${error.message}); waiting instead`);
      await dispatchWait(api, repository, run.id);
      return "wait";
    }
  }
  const { jobs } = await api(`repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`);
  if (!verificationMayHaveSettled(run, jobs)) {
    log(`#${pullRequest.number}: held ${headSha}; run ${run.id} settles the hold itself`);
    return "pending";
  }
  await dispatchWait(api, repository, run.id);
  log(`#${pullRequest.number}: held ${headSha}; waiting for run ${run.id} to end`);
  return "wait";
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
 * The verification job's step: settles or reruns for the holds of `headSha`. It reports a failure
 * as a warning and never throws, so it cannot change the verdict it publishes.
 */
export async function settle({
  api,
  repository,
  headSha,
  testedBase,
  verification,
  superseded,
  runId,
  runUrl,
  log = console.log,
}) {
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
    const decision = settleDecision({ holds, covered, verification, superseded });
    if (decision.action === "rerun") {
      await dispatchWait(api, repository, runId);
      log(`A hold on ${headSha} is for a newer main than ${testedBase}; this run runs again`);
    } else if (decision.action === "unknown") {
      log(
        `::warning::A hold on ${headSha} stays open: its main commit or the tested base is unreadable`,
      );
    } else if (decision.action === "settle") {
      for (const hold of decision.holds) {
        await api(`repos/${repository}/check-runs/${hold.id}`, {
          method: "PATCH",
          body: {
            status: "completed",
            conclusion: decision.conclusion,
            details_url: runUrl,
            output: {
              title: MAIN_MOVED_HOLD_TITLE,
              summary: `Code quality verified this head on \`main\` at ${testedBase}, which contains ${hold.external_id}: ${verification}.`,
            },
          },
        });
      }
      log(
        `Settled ${decision.holds.length} of ${holds.length} holds on ${headSha}: ${decision.conclusion}`,
      );
    }
    return decision.action;
  } catch (error) {
    log(`::warning::Holds on ${headSha} were not settled: ${error.message}`);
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
      const decision = waitDecision(await holdsOf(api, repository, run.head_sha));
      if (decision === "rerun") {
        await api(`repos/${repository}/actions/runs/${runId}/rerun`, { method: "POST" });
        log(`Run ${runId} ended with a hold of ${run.head_sha} open; reran it`);
      } else log(`Run ${runId} settled every hold of ${run.head_sha}`);
      return decision;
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
    await settle({
      api: githubApi(),
      repository,
      headSha: process.env.HEAD_SHA,
      testedBase: process.env.TESTED_BASE,
      verification: process.env.VERIFICATION,
      superseded: process.env.SUPERSEDED ?? "",
      runId: process.env.GITHUB_RUN_ID,
      runUrl,
    });
    return;
  }
  if (mode === "wait") {
    await wait({ api: githubApi(), repository, runId: process.env.RUN_ID });
    return;
  }
  if (mode !== "hold") throw new Error("ci_main_moved_mode");
  const limit = spendableGitHubApi(await readCoreBudget(githubApi()), GITHUB_API_RELEASE_RESERVE);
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
