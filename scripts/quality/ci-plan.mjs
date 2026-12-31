import { appendFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { githubApi, retryTransient } from "./lib/ci-github-rest.mjs";
import { readLandedPush } from "./lib/ci-landed-push.mjs";
import { MAIN_REF } from "./lib/ci-main-moved.mjs";
import { readMainPassedPush } from "./lib/ci-main-passed-push.mjs";
import { readPassedBase } from "./lib/ci-passed-base.mjs";
import { createCiVerificationPlan } from "./lib/ci-verification-plan.mjs";
import { contains, gitPort, readMainRed } from "./lib/main-red-marker.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../..");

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
const git = gitPort(repositoryRoot);
const pushesMain = process.env.GITHUB_EVENT_NAME === "push" && process.env.GITHUB_REF === MAIN_REF;
const mainPassedPush = pushesMain
  ? await readMainPassedPush({
      api: retryTransient(githubApi()),
      repository: process.env.GITHUB_REPOSITORY,
      revision: event.after,
      isAncestor: (commit, revision) => contains(git, commit, revision) === true,
    })
  : null;
// Without a known earlier pass, this push may carry pushes that were never verified (ADR-1044).
if (mainPassedPush?.status === "unread")
  process.stdout.write(
    `::notice::ci_main_pass_unread: ${mainPassedPush.detail}. This push runs every check.\n`,
  );
if (mainPassedPush?.status === "none")
  process.stdout.write(
    "::notice::ci_main_pass_not_found: no listed main check passed on an earlier commit of this push. This push runs every check.\n",
  );
const landedPush = pushesMain
  ? await readLandedPush({
      api: retryTransient(githubApi()),
      repository: process.env.GITHUB_REPOSITORY,
      tree: git(["rev-parse", "HEAD^{tree}"]).stdout.trim(),
      red: readMainRed(git).status,
      attempt: Number(process.env.GITHUB_RUN_ATTEMPT ?? "1"),
      now: Date.now(),
    })
  : null;
if (landedPush?.detail)
  process.stdout.write(
    `::notice::ci_landing_unread: ${landedPush.detail}. This push verifies itself.\n`,
  );
const plan = createCiVerificationPlan({
  repositoryRoot,
  event: { ...event, eventName: process.env.GITHUB_EVENT_NAME },
  expectedRevision: process.env.EXPECTED_REVISION ?? "",
  passedBase: passed.base ?? null,
  mainPassedPush,
  landedPush,
});
await appendFile(
  process.env.GITHUB_OUTPUT,
  Object.entries(plan)
    .map(([key, value]) => `${key}=${value}\n`)
    .join(""),
);
process.stdout.write(`${JSON.stringify(plan)}\n`);
