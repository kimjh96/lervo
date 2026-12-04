import { appendFile } from "node:fs/promises";

import { observeReleaseCi } from "../lib/ci-release-observation.mjs";

// `--plan` admits the source of a preparation; `--full --prepared` admits the tag of a preparation
// commit that main contains, from its dispatched run (ADR-0712).
const result = observeReleaseCi({
  repository: process.env.GITHUB_REPOSITORY,
  revision: process.env.RELEASE_SOURCE_SHA,
  runId: process.env.RELEASE_CI_RUN_ID,
  requireFull: process.argv.includes("--full"),
  prepared: process.argv.includes("--prepared"),
});
process.stdout.write(`${JSON.stringify(result)}\n`);
if (process.argv.includes("--plan"))
  await appendFile(process.env.GITHUB_OUTPUT, `status=${result.status}\nreason=${result.reason}\n`);
else if (result.status !== "ready") process.exitCode = 1;
