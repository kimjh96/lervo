import { appendFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { githubApi, retryTransient } from "./lib/ci-github-rest.mjs";
import { readPassedBase } from "./lib/ci-passed-base.mjs";
import { createCiVerificationPlan } from "./lib/ci-verification-plan.mjs";

const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, "utf8"));
const passed =
  process.env.GITHUB_EVENT_NAME === "pull_request"
    ? await readPassedBase({
        api: retryTransient(githubApi()),
        repository: process.env.GITHUB_REPOSITORY,
        runId: process.env.GITHUB_RUN_ID,
        attempt: Number(process.env.GITHUB_RUN_ATTEMPT ?? "1"),
      })
    : { status: "none" };
// Without a readable earlier pass the run verifies the pull request's whole selection (ADR-1035).
if (passed.status === "unread")
  process.stdout.write(
    `::notice::ci_passed_base_unread: ${passed.detail}. This rerun verifies the whole selection of the pull request.\n`,
  );
const plan = createCiVerificationPlan({
  repositoryRoot: resolve(import.meta.dirname, "../.."),
  event: { ...event, eventName: process.env.GITHUB_EVENT_NAME },
  expectedRevision: process.env.EXPECTED_REVISION ?? "",
  passedBase: passed.base ?? null,
});
await appendFile(
  process.env.GITHUB_OUTPUT,
  Object.entries(plan)
    .map(([key, value]) => `${key}=${value}\n`)
    .join(""),
);
process.stdout.write(`${JSON.stringify(plan)}\n`);
