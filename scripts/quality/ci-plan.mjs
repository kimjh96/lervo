import { appendFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { githubApi, retryTransient } from "./lib/ci-github-rest.mjs";
import { readLandedPush } from "./lib/ci-landed-push.mjs";
import { checksLanding, landingAsPullRequest } from "./lib/ci-landing-check.mjs";
import { checksMain, MAIN_CHECK_PLANS_AS } from "./lib/ci-main-check.mjs";
import { readMainPassedPush } from "./lib/ci-main-passed-push.mjs";
import { readPassedBase } from "./lib/ci-passed-base.mjs";
import { PROOF_RECORDING_CALL_MS, readProofRecording } from "./lib/ci-proof-recording.mjs";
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
// The check that the landing step dispatches for its merge plans as the push's own does (ADR-1192).
const pushesMain = checksMain({
  event: process.env.GITHUB_EVENT_NAME,
  ref: process.env.GITHUB_REF,
});
const mainPassedPush = pushesMain
  ? await readMainPassedPush({
      api: retryTransient(githubApi()),
      repository: process.env.GITHUB_REPOSITORY,
      revision: git(["rev-parse", "HEAD"]).stdout.trim(),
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
const ref = process.env.GITHUB_REF;
/** The event this run plans as: a landing's check as its pull request's (ADR-1193). */
const plannedAs = checksLanding({ event: process.env.GITHUB_EVENT_NAME, ref })
  ? landingAsPullRequest({
      ref,
      head: git(["rev-parse", "HEAD"]).stdout.trim(),
      main: event.inputs?.base_sha,
    })
  : { eventName: pushesMain ? MAIN_CHECK_PLANS_AS : process.env.GITHUB_EVENT_NAME };
const plan = createCiVerificationPlan({
  repositoryRoot,
  event: { ...event, ...plannedAs },
  expectedRevision: process.env.EXPECTED_REVISION ?? "",
  passedBase: passed.base ?? null,
  mainPassedPush,
  landedPush,
  proofs: process.env.LERVO_CI_TEST_PROOFS,
});
const recording = await readProofRecording({
  // Not tried again: without an answer the run only records nothing.
  api: githubApi({ timeoutMs: PROOF_RECORDING_CALL_MS }),
  repository: process.env.GITHUB_REPOSITORY,
  runId: process.env.GITHUB_RUN_ID,
  ref,
  plan,
  eventName: plannedAs.eventName,
  proofs: process.env.LERVO_CI_TEST_PROOFS,
});
if (recording.code)
  process.stdout.write(
    `::notice::${recording.code}: ${recording.detail}. This run records no functions.\n`,
  );
await appendFile(
  process.env.GITHUB_OUTPUT,
  Object.entries({
    ...plan,
    plannedEvent: plannedAs.eventName,
    recordFunctions: recording.records,
  })
    .map(([key, value]) => `${key}=${value}\n`)
    .join(""),
);
process.stdout.write(`${JSON.stringify(plan)}\n`);
