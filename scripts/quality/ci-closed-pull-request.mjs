#!/usr/bin/env node
// Cancels the pull request runs of a branch once its pull request closes or merges (ADR-0801).
// GitHub keeps a queued run after its pull request closes, and the account runs 20 jobs at once
// (ADR-0741): at 23:07Z on 2026-12-08, 11 of 40 queued runs belonged to branches with no open pull
// request, while #1548's shards waited more than 28 minutes to start. A run that verifies a head
// nothing will merge only delays the runs of open pull requests.
import { readFileSync } from "node:fs";

import {
  BudgetSpentError,
  allPages,
  githubApi,
  readCoreBudget,
  retryTransient,
} from "./lib/ci-github-rest.mjs";
import { GITHUB_API_RELEASE_RESERVE, spendableGitHubApi } from "./lib/github-api-budget.mjs";

// Every state of a run that has not ended; GitHub filters runs by one status at a time.
export const UNFINISHED_RUN_STATUSES = ["queued", "in_progress", "waiting", "pending", "requested"];

/**
 * Cancels every unfinished `pull_request` run of the closed pull request's branch, except this
 * run, and returns their ids. Runs of `main` pushes and dispatched runs, such as a prepared
 * release's, have other events and stay. A branch that another open pull request still uses keeps
 * its runs, and a run of a same-named branch in another repository is not this branch's.
 */
export async function cancelClosedRuns({
  api: givenApi,
  repository,
  pullRequest,
  ownRunId,
  sleep,
  log = console.log,
}) {
  const api = retryTransient(givenApi, { sleep });
  const branch = pullRequest?.head?.ref;
  const headRepository = pullRequest?.head?.repo?.full_name;
  if (!branch || !headRepository) throw new Error("ci_closed_pull_request_head_unknown");
  const owner = headRepository.split("/")[0];
  const others = await api(
    `repos/${repository}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`,
  );
  if ((others ?? []).length > 0) {
    log(`#${others[0].number} still uses ${branch}, so its runs stay`);
    return [];
  }
  const cancelled = [];
  const seen = new Set([String(ownRunId)]);
  for (const status of UNFINISHED_RUN_STATUSES) {
    const runs = await allPages(
      api,
      `repos/${repository}/actions/runs?event=pull_request&branch=${encodeURIComponent(branch)}&status=${status}`,
      (page) => page?.workflow_runs,
    );
    for (const run of runs) {
      if (seen.has(String(run.id)) || run.head_repository?.full_name !== headRepository) continue;
      seen.add(String(run.id));
      try {
        await api(`repos/${repository}/actions/runs/${run.id}/cancel`, { method: "POST" });
        cancelled.push(run.id);
      } catch (error) {
        if (error instanceof BudgetSpentError) throw error;
        // A run that ended between the read and the cancel is refused; it holds no runner.
        log(`::warning::Run ${run.id} was not cancelled: ${error.message}`);
      }
    }
  }
  log(`Cancelled ${cancelled.length} runs of ${branch}: ${cancelled.join(", ") || "none"}`);
  return cancelled;
}

async function main() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  // It stops before the release reserve (ADR-0718).
  const limit = spendableGitHubApi(await readCoreBudget(githubApi()), GITHUB_API_RELEASE_RESERVE);
  await cancelClosedRuns({
    api: githubApi({ limit }),
    repository: process.env.GITHUB_REPOSITORY,
    pullRequest: event.pull_request,
    ownRunId: process.env.GITHUB_RUN_ID,
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
