// Reads the check of `main` that a dispatched release preparation follows (ADR-1192), and gives the
// job its commit. `--passed` also refuses one that did not pass, for a preparation without a tag step.
import { appendFile } from "node:fs/promises";

import { readFollowedCheck } from "../lib/followed-main-check.mjs";
import { createGitHubApi } from "../lib/github-api-retry.mjs";

const { FOLLOWED_RUN, GITHUB_ENV, GITHUB_OUTPUT, GITHUB_REPOSITORY } = process.env;
try {
  const { source, tagOnly } = readFollowedCheck({
    runId: FOLLOWED_RUN ?? "",
    repository: GITHUB_REPOSITORY,
    request: createGitHubApi(),
  });
  if (tagOnly && process.argv.includes("--passed"))
    throw new Error(`release_followed_run_failed: run ${FOLLOWED_RUN} did not pass.`);
  await appendFile(GITHUB_OUTPUT, `source=${source}\ntagOnly=${tagOnly}\n`);
  await appendFile(GITHUB_ENV, `RELEASE_SOURCE_SHA=${source}\nTAG_ONLY=${tagOnly}\n`);
} catch (error) {
  process.stdout.write(`::error title=Release preparation blocked::${error.message}\n`);
  process.exitCode = 1;
}
