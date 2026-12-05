import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { ghPort, runMainGuard } from "./lib/main-guard-run.mjs";
import { gitPort } from "./lib/main-red-marker.mjs";

// ADR-0725, decision 2: the main guard, run by main-guard.yml after a Code quality push run on main.
const repositoryRoot = resolve(import.meta.dirname, "../..");
const action = runMainGuard({
  git: gitPort(repositoryRoot),
  gh: ghPort(repositoryRoot),
  repositoryRoot,
  environment: process.env,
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
