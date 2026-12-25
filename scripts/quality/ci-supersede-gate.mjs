import { execFileSync } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";

import { githubApi, retryTransient } from "./lib/ci-github-rest.mjs";
import { mainTestsElsewhere } from "./lib/ci-main-test-progress.mjs";
import { decideSupersede } from "./lib/ci-supersede-gate.mjs";

// ADR-0741, decision 1, and ADR-0982. A failed gate step would fail a build that passed, so every
// failure here runs the tests and the step still succeeds.
const git = (args) =>
  execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
const unreadReasons = new Set([
  "head_unreadable",
  "head_changes_unreadable",
  "main_runs_unreadable",
  "gate_failed",
]);
let decision;
try {
  const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, "utf8"));
  decision = await decideSupersede({
    repository: process.env.REPOSITORY,
    revision: process.env.GITHUB_SHA,
    commits: event.commits,
    distributionRequired: process.env.DISTRIBUTION_REQUIRED === "true",
    git,
    testedElsewhere: () =>
      mainTestsElsewhere({
        api: retryTransient(githubApi()),
        repository: process.env.REPOSITORY,
        runId: process.env.GITHUB_RUN_ID,
        runNumber: Number(process.env.GITHUB_RUN_NUMBER),
      }),
  });
} catch {
  decision = { superseded: false, reason: "gate_failed", head: null };
}
const sha = process.env.GITHUB_SHA;
if (decision.superseded) {
  await appendFile(process.env.GITHUB_OUTPUT, "superseded=true\n");
  console.log(
    `main moved to ${decision.head}, whose run checks at least as much, and another main run carries the tests, so ${sha} skips its tests and the run is cancelled after lint.`,
  );
} else {
  if (unreadReasons.has(decision.reason))
    console.log(`::warning title=Superseded gate::${decision.reason}; the tests run.`);
  console.log(
    `${sha} runs its tests: ${decision.reason}${decision.head ? ` (main at ${decision.head})` : ""}.`,
  );
}
