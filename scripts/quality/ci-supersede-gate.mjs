import { execFileSync } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";

import { githubApi, retryTransient } from "./lib/ci-github-rest.mjs";
import { GATE_MOMENT, mainTestPlace } from "./lib/ci-main-test-progress.mjs";
import { decideSupersede, UNREAD_REASONS } from "./lib/ci-supersede-gate.mjs";

// ADR-0741, decision 1, ADR-0983, ADR-1011, ADR-1024, and ADR-1037. The plan job asks as its last step, and
// the build job asks again as its last. A failed gate step would fail a job that passed, so every
// failure here runs the tests and the step still succeeds.
const git = (args) =>
  execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
const { MOMENT: moment } = process.env;
const unreadReasons = new Set(Object.values(UNREAD_REASONS));
let decision;
try {
  if (!Object.values(GATE_MOMENT).includes(moment)) throw new Error("ci_gate_moment_invalid");
  const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, "utf8"));
  decision = await decideSupersede({
    repository: process.env.REPOSITORY,
    revision: process.env.GITHUB_SHA,
    commits: event.commits,
    distributionRequired: process.env.DISTRIBUTION_REQUIRED === "true",
    adeRequired: process.env.ADE_REQUIRED === "true",
    git,
    testPlace: (asked) =>
      mainTestPlace({
        api: retryTransient(githubApi()),
        moment,
        repository: process.env.REPOSITORY,
        runId: process.env.GITHUB_RUN_ID,
        runNumber: Number(process.env.GITHUB_RUN_NUMBER),
        ...asked,
      }),
  });
} catch {
  decision = { superseded: false, reason: UNREAD_REASONS.gate, head: null };
}
const sha = process.env.GITHUB_SHA;
if (decision.superseded) {
  await appendFile(process.env.GITHUB_OUTPUT, "superseded=true\n");
  console.log(
    `main moved to ${decision.head} and another main run carries the tests (${decision.reason}), so ${sha} skips its ${moment === GATE_MOMENT.planned ? "build, tests, and ADE checks" : "tests"} and the run is cancelled after lint.`,
  );
} else {
  if (unreadReasons.has(decision.reason))
    console.log(`::warning title=Superseded gate::${decision.reason}; the tests run.`);
  console.log(
    `${sha} runs its tests: ${decision.reason}${decision.head ? ` (main at ${decision.head})` : ""}.`,
  );
}
