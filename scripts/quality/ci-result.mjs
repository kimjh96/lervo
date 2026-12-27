import { appendFile } from "node:fs/promises";

import { adeVerdictInputs } from "./lib/ci-ade-scope.mjs";
import {
  awaitBaseChangeHold,
  cancelledBeforeVerdict,
  ownRunFailed,
} from "./lib/ci-base-change-takeover.mjs";
import { GATE_MOMENT } from "./lib/ci-main-test-progress.mjs";
import { CI_VERIFICATION_CONTRACT } from "./lib/ci-verification-plan.mjs";
import { aggregateCiVerification } from "./lib/ci-verification-result.mjs";

// The base-change hold waited about three minutes for a runner on 2026-12-06 and 2026-12-08.
const BASE_CHANGE_HOLD_TIMEOUT_MS = 10 * 60_000;
const BASE_CHANGE_HOLD_POLL_MS = 20_000;

/** One GitHub REST read with the job's token; a refused or stalled read throws. */
async function request(path) {
  const response = await fetch(
    `${process.env.GITHUB_API_URL ?? "https://api.github.com"}/${path}`,
    {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${process.env.GH_TOKEN}`,
        "x-github-api-version": "2022-11-28",
      },
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) throw new Error(`ci_base_change_read_failed: HTTP ${response.status} ${path}`);
  return response.json();
}

const jobs = JSON.parse(process.env.CI_JOBS);
const plan = jobs.plan.outputs;
const { legacy: adeUnverifiable, ...adeInputs } = adeVerdictInputs(jobs);
if (adeUnverifiable)
  console.error(
    "::error::This run started before Code quality verified the ADE (ADR-0800), and its change reaches the ADE. Push to the pull request to verify it on the current definition.",
  );
/** Which gate superseded the run, or null; the plan job asks first (ADR-1037), the build job last. */
function supersededAt() {
  if (!["success", "cancelled"].includes(jobs.supersede?.result)) return null;
  if (plan.superseded === "true") return GATE_MOMENT.planned;
  return jobs["release-artifacts"].outputs?.superseded === "true" ? GATE_MOMENT.built : null;
}
let status = aggregateCiVerification({
  coverage: plan.coverage,
  plan: jobs.plan.result,
  quality: jobs.quality.result,
  build: jobs["release-artifacts"].result,
  tests: jobs.test.result,
  distribution: jobs.distribution.result,
  distributionRequired: plan.distribution === "true",
  // A plan that asks for no ADE verdict the run can check fails it (ADR-0800).
  ...adeInputs,
  // Only a `main` push run's plan or build job can supersede the run (ADR-0741, ADR-0983). A
  // cancel request that failed leaves the tests skipped and the run failed, never passed.
  supersededAt: supersededAt(),
});
let supersededBy = status === "superseded" ? "main_head" : null;

/** Whether a base-change run holds the required check on this head; an unread hold is no hold. */
async function heldByBaseChange() {
  try {
    const hold = await awaitBaseChangeHold({
      request,
      repository: process.env.GITHUB_REPOSITORY,
      runId: process.env.GITHUB_RUN_ID,
      headSha: process.env.HEAD_SHA,
      pullRequest: process.env.PULL_REQUEST,
      timeoutMs: BASE_CHANGE_HOLD_TIMEOUT_MS,
      pollMs: BASE_CHANGE_HOLD_POLL_MS,
    });
    return hold === "held";
  } catch (error) {
    console.error(
      `::warning::The base-change hold could not be read, so this run fails: ${error.message}`,
    );
    return false;
  }
}

/**
 * Whether none of this run's own jobs failed. `needs` reports the test matrix as one result, so a
 * failed shard can read as cancelled there (ADR-0783); an unread job list counts as failed.
 */
async function noOwnJobFailed() {
  try {
    return !ownRunFailed(
      await request(
        `repos/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}/jobs?per_page=100`,
      ),
    );
  } catch (error) {
    console.error(
      `::warning::This run's jobs could not be read, so it counts as failed: ${error.message}`,
    );
    return false;
  }
}

// A pull request run that a cancellation ended before any of its jobs failed gave no verdict. Only
// a pull request run reads this: a base change may hold its check, and its settle step keeps the
// holds a newer main opened rather than failing them (ADR-0786).
const cancelledWithoutVerdict =
  status === "failed" &&
  process.env.GITHUB_EVENT_NAME === "pull_request" &&
  cancelledBeforeVerdict(jobs) &&
  (await noOwnJobFailed());

// A base change cancels the pull request run of the same head and holds the required check itself;
// this run then gives way rather than leave a failure GitHub would require too (ADR-0783).
if (cancelledWithoutVerdict && (await heldByBaseChange())) {
  status = "superseded";
  supersededBy = "base_change";
}
const receipt = {
  schemaVersion: 1,
  verificationContract: CI_VERIFICATION_CONTRACT,
  revision: plan.revision ?? process.env.GITHUB_SHA,
  runId: process.env.GITHUB_RUN_ID,
  coverage: plan.coverage ?? "unknown",
  // `affected`: the tests of the units the pull request affects ran (ADR-0725); `full`: all ran.
  testSelection: plan.testSelection || "unknown",
  // Runs whose own jobs verified identical content; null means this run executed the component.
  reusedRuns: {
    build: plan.reuseBuild || null,
    tests: plan.reuseTests || null,
    distribution: plan.reuseDistribution || null,
  },
  // `refused`: a null above may hide a verified run; `skipped`: no lookup was made (ADR-0718).
  reuseLookup: plan.reuseLookup || "unknown",
  status,
  // `main_head`: a newer main commit runs the tests; `base_change`: a base-change run holds the
  // required check on this head.
  supersededBy,
  jobs: Object.fromEntries(Object.entries(jobs).map(([name, job]) => [name, job.result])),
};
await appendFile(
  process.env.GITHUB_STEP_SUMMARY,
  `\`\`\`json\n${JSON.stringify(receipt, null, 2)}\n\`\`\`\n`,
);
process.stdout.write(`${JSON.stringify(receipt)}\n`);
// A run the base change superseded is no longer failed, so only a failed run reports a cancel.
const cancelled = status === "failed" && cancelledWithoutVerdict;
// The next steps name a superseded run, so release admission reads it from the run's jobs.
await appendFile(
  process.env.GITHUB_OUTPUT,
  `status=${status}\nsuperseded-by=${supersededBy ?? ""}\ncancelled=${cancelled}\n`,
);
// A superseded run is no verdict, not a failure; the gate's or the base change's cancellation ends
// the run.
if (status === "failed") process.exitCode = 1;
