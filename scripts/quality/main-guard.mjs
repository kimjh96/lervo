import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { setTimeout as sleep } from "node:timers/promises";

import { awaitGuardedRun } from "./lib/main-guard-dispatch.mjs";
import { ghPort, runMainGuard } from "./lib/main-guard-run.mjs";
import { gitPort } from "./lib/main-red-marker.mjs";

// ADR-0725, decision 2: the main guard, run by main-guard.yml after a Code quality push run on
// main, or dispatched with `DISPATCHED_RUN_ID` for a run that was rerun with the Actions token.
const repositoryRoot = resolve(import.meta.dirname, "../..");
const git = gitPort(repositoryRoot);
const gh = ghPort(repositoryRoot);
let environment = process.env;
if (process.env.DISPATCHED_RUN_ID) {
  const guarded = await awaitGuardedRun({
    gh,
    repository: process.env.GITHUB_REPOSITORY,
    runId: process.env.DISPATCHED_RUN_ID,
    sleep,
  });
  if (guarded === null) {
    process.stdout.write("main guard: not a Code quality push run on main; nothing to guard\n");
    process.exit(0);
  }
  // The guard reads the finished commit's workspace, as a `workflow_run` checkout gives it.
  if (git(["checkout", "--quiet", "--detach", guarded.HEAD_SHA]).status !== 0)
    throw new Error("main_guard_checkout_failed");
  environment = { ...process.env, ...guarded };
}
const action = runMainGuard({
  git,
  gh,
  repositoryRoot,
  environment,
  now: new Date(),
  ledgerDirectory: mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "main-guard-ledgers-")),
});
const revert = action.revert === undefined ? "" : `, revert ${action.revert}`;
process.stdout.write(
  `main guard: ${action.action}${action.cause ? ` (${action.cause})` : ""}${revert}\n`,
);
// The mark stands; a revert step that failed after it fails the run visibly.
if (
  action.revert !== undefined &&
  !["opened", "main_guard_revert_conflict"].includes(action.revert)
)
  process.exitCode = 1;
