import { execFileSync } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";

import { decideSupersede } from "./lib/ci-supersede-gate.mjs";

// ADR-0741, decision 1. A failed gate job would fail a run whose checks passed, so every failure
// here runs the tests and the step still succeeds.
const git = (args) =>
  execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
let decision;
try {
  const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, "utf8"));
  decision = decideSupersede({
    repository: process.env.REPOSITORY,
    revision: process.env.GITHUB_SHA,
    commits: event.commits,
    distributionRequired: process.env.DISTRIBUTION_REQUIRED === "true",
    git,
  });
} catch {
  decision = { superseded: false, reason: "gate_failed", head: null };
}
const sha = process.env.GITHUB_SHA;
if (decision.superseded) {
  await appendFile(process.env.GITHUB_OUTPUT, "superseded=true\n");
  console.log(
    `main moved to ${decision.head}, whose run checks at least as much, so ${sha} skips its tests and the run is cancelled after lint.`,
  );
} else {
  if (["head_unreadable", "head_changes_unreadable", "gate_failed"].includes(decision.reason))
    console.log(`::warning title=Superseded gate::${decision.reason}; the tests run.`);
  console.log(
    `${sha} runs its tests: ${decision.reason}${decision.head ? ` (main at ${decision.head})` : ""}.`,
  );
}
