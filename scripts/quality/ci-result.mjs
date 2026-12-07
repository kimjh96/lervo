import { appendFile } from "node:fs/promises";

import { CI_VERIFICATION_CONTRACT } from "./lib/ci-verification-plan.mjs";
import { aggregateCiVerification } from "./lib/ci-verification-result.mjs";

const jobs = JSON.parse(process.env.CI_JOBS);
const plan = jobs.plan.outputs;
const status = aggregateCiVerification({
  coverage: plan.coverage,
  plan: jobs.plan.result,
  quality: jobs.quality.result,
  build: jobs["release-artifacts"].result,
  tests: jobs.test.result,
  distribution: jobs.distribution.result,
  distributionRequired: plan.distribution === "true",
  // Only a `main` push run has a gate (ADR-0741); elsewhere the jobs are absent or skipped. A
  // cancel request that failed leaves the tests skipped and the run failed, never passed.
  superseded:
    jobs.gate?.outputs?.superseded === "true" &&
    ["success", "cancelled"].includes(jobs.supersede?.result),
});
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
  jobs: Object.fromEntries(Object.entries(jobs).map(([name, job]) => [name, job.result])),
};
await appendFile(
  process.env.GITHUB_STEP_SUMMARY,
  `\`\`\`json\n${JSON.stringify(receipt, null, 2)}\n\`\`\`\n`,
);
process.stdout.write(`${JSON.stringify(receipt)}\n`);
// The next step names a superseded run, so release admission reads it from the run's jobs.
await appendFile(process.env.GITHUB_OUTPUT, `status=${status}\n`);
// A superseded run is no verdict, not a failure; the gate's cancellation ends the run.
if (status === "failed") process.exitCode = 1;
