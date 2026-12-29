#!/usr/bin/env node
// Runs first in Code quality's plan job: ends the older runs this run replaces (ADR-1033), and this
// run when its pull request is closed (ADR-1120). It only frees runners, so a call GitHub refuses is a
// warning and this run goes on.
import { cancelWhenClosed } from "./lib/ci-closed-pull-request.mjs";
import { githubApi } from "./lib/ci-github-rest.mjs";
import { cancelOlderRuns } from "./lib/ci-older-runs.mjs";

const { GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_EVENT_NAME, BRANCH, PULL_REQUEST } = process.env;

const api = githubApi();
const repository = GITHUB_REPOSITORY;
const current = {
  id: Number(GITHUB_RUN_ID),
  event: GITHUB_EVENT_NAME,
  branch: BRANCH,
  pullRequest: Number(PULL_REQUEST),
};
const { cancelled, failed } = await cancelOlderRuns({ api, repository, current });
console.log(`Older runs cancelled: ${cancelled.join(", ") || "none"}`);
for (const cause of failed)
  console.log(
    `::warning::ci_older_runs_not_cancelled: An older run may still use runners (${cause}). Nothing to do: it ends by itself, and this run goes on.`,
  );
try {
  if (await cancelWhenClosed({ api, repository, current }))
    console.log("Pull request closed: this run was cancelled.");
} catch (error) {
  console.log(
    `::warning::ci_closed_pull_request_unread: Whether the pull request is closed is unknown, or this run could not be cancelled (${error.message}). Nothing to do: it goes on.`,
  );
}
