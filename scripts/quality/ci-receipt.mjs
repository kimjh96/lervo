import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { checksLanding } from "./lib/ci-landing-check.mjs";
import { checksMain } from "./lib/ci-main-check.mjs";
import { MAIN_REF } from "./lib/ci-main-moved.mjs";
import { CI_VERIFICATION_CONTRACT } from "./lib/ci-verification-plan.mjs";

/** Writes one small receipt per component this run executed itself, for later runs to find. */
const directory = process.argv[2];
const jobs = JSON.parse(process.env.CI_JOBS);
const plan = jobs.plan.outputs;
const executed = {
  build: !plan.reuseBuild && jobs["release-artifacts"].result === "success",
  // An affected selection (ADR-0725) ran part of the suite; reuse must only find full runs.
  tests: !plan.reuseTests && plan.testSelection === "full" && jobs.test.result === "success",
  distribution: !plan.reuseDistribution && jobs.distribution.result === "success",
  // A run that let an advisory stand (ADR-1216) is no pass for a run that has to fail on it.
  ade:
    !plan.reuseAde &&
    jobs.ade.result === "success" &&
    jobs.ade.outputs?.advisories !== "open" &&
    jobs["ade-browser"].result === "success",
};
const eventName = process.env.GITHUB_EVENT_NAME;
const passes = {
  // The push that merges this landing takes its pass, when `main` then has this tree (ADR-1187).
  landing: checksLanding({ event: eventName, ref: process.env.GITHUB_REF }),
  // Until the next one is due, a push may take a landing's pass.
  whole:
    executed.tests &&
    (checksMain({ event: eventName, ref: process.env.GITHUB_REF }) ||
      (eventName === "schedule" && process.env.GITHUB_REF === MAIN_REF)),
};
const digests = { tests: plan.testDigest, ade: plan.adeDigest };
await mkdir(directory, { recursive: true });
for (const [component, ran] of Object.entries({ ...executed, ...passes })) {
  if (!ran) continue;
  await writeFile(
    resolve(directory, `${component}.json`),
    `${JSON.stringify({
      schemaVersion: 1,
      verificationContract: CI_VERIFICATION_CONTRACT,
      component,
      digest: digests[component] ?? plan.tree,
      revision: plan.revision,
      runId: process.env.GITHUB_RUN_ID,
      ...(component === "build" ? { releaseMetadata: plan.releaseMetadata } : {}),
    })}\n`,
  );
}
await appendFile(process.env.GITHUB_OUTPUT, `landing=${passes.landing}\nwhole=${passes.whole}\n`);
process.stdout.write(`${JSON.stringify({ ...executed, ...passes })}\n`);
