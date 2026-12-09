import { readFile } from "node:fs/promises";

import { renderAdeReleasePrBody } from "../lib/ade-release-pr-body.mjs";

// Run from the prepared worktree, so the version is the one the candidate commits.
const existingBody = process.env.RELEASE_EXISTING_PR_BODY_PATH
  ? JSON.parse(await readFile(process.env.RELEASE_EXISTING_PR_BODY_PATH, "utf8")).body
  : undefined;
const { version } = JSON.parse(await readFile("apps/ade/package.json", "utf8"));
process.stdout.write(
  renderAdeReleasePrBody({
    repository: process.env.GITHUB_REPOSITORY,
    sourceRevision: process.env.RELEASE_SOURCE_SHA,
    releaseRevision: process.env.RELEASE_CANDIDATE_SHA,
    version,
    runId: process.env.GITHUB_RUN_ID,
    existingBody,
  }),
);
