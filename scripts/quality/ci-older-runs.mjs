#!/usr/bin/env node
// Runs first in Code quality's plan job: ends the older runs this run replaces (ADR-1033). It only
// frees their runners, so a call GitHub refuses is a warning and this run goes on.
import { githubApi } from "./lib/ci-github-rest.mjs";
import { cancelOlderRuns } from "./lib/ci-older-runs.mjs";

const { GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_EVENT_NAME, BRANCH, PULL_REQUEST } = process.env;

const { cancelled, failed } = await cancelOlderRuns({
  api: githubApi(),
  repository: GITHUB_REPOSITORY,
  current: {
    id: Number(GITHUB_RUN_ID),
    event: GITHUB_EVENT_NAME,
    branch: BRANCH,
    pullRequest: Number(PULL_REQUEST),
  },
});
console.log(`Older runs cancelled: ${cancelled.join(", ") || "none"}`);
for (const cause of failed)
  console.log(
    `::warning::ci_older_runs_not_cancelled: An older run may still use runners (${cause}). Nothing to do: it ends by itself, and this run goes on.`,
  );
