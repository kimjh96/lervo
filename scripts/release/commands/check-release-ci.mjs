import { appendFile } from "node:fs/promises";

import { blockedPreparationNotice } from "../lib/ci-release-admission.mjs";
import {
  mainContains,
  observeReleaseCi,
  pullRequestPinned,
} from "../lib/ci-release-observation.mjs";

// `--plan` admits the source of a preparation, and a blocked dispatched one fails (ADR-0781);
// `--full --prepared` admits the tag of a preparation commit that main contains, from its
// dispatched run (ADR-0712). With RELEASE_PINNED_PULL_REQUEST and RELEASE_PINNED_HEAD, the tag may
// also name the head that the open release pull request's review approved, before it merges
// (ADR-0767).
const repository = process.env.GITHUB_REPOSITORY;
const prepared = process.argv.includes("--prepared");
const requireFull = process.argv.includes("--full");
const pinned = process.env.RELEASE_PINNED_PULL_REQUEST ?? "";
const head = process.env.RELEASE_PINNED_HEAD ?? "";
if (pinned !== "" && !(prepared && requireFull)) throw new Error("release_pin_needs_prepared_tag");
const result = observeReleaseCi({
  repository,
  revision: process.env.RELEASE_SOURCE_SHA,
  runId: process.env.RELEASE_CI_RUN_ID,
  requireFull,
  prepared,
  contains:
    pinned === ""
      ? mainContains
      : (revision) =>
          mainContains(revision) ||
          pullRequestPinned(revision, { repository, number: pinned, head }),
});
process.stdout.write(`${JSON.stringify(result)}\n`);
if (process.argv.includes("--plan")) {
  await appendFile(process.env.GITHUB_OUTPUT, `status=${result.status}\nreason=${result.reason}\n`);
  const notice = blockedPreparationNotice({
    result,
    revision: process.env.RELEASE_SOURCE_SHA,
    eventName: process.env.GITHUB_EVENT_NAME,
  });
  process.stdout.write(notice.annotation);
  if (notice.failed) process.exitCode = 1;
} else if (result.status !== "ready") process.exitCode = 1;
