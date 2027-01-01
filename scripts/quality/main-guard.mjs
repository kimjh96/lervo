import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { setTimeout as sleep } from "node:timers/promises";

import { awaitGuardedRun } from "./lib/main-guard-dispatch.mjs";
import { ghPort, runMainGuard, writeOwedStop } from "./lib/main-guard-run.mjs";
import { continueSearch, startSearchBelow } from "./lib/main-guard-search-run.mjs";
import { probedEntry } from "./lib/main-guard-search.mjs";
import { gitPort, readMainRed } from "./lib/main-red-marker.mjs";

// ADR-0725, decision 2: the main guard, run by main-guard.yml after a Code quality push run on
// main, or dispatched with `DISPATCHED_RUN_ID` for a run that was rerun with the Actions token.
// ADR-0741, decision 3: it also continues the search for a red merge among superseded commits,
// after any guarded push run, when a probe dispatches it at its end, and on a schedule that only
// continues the search, so a lost wake-up costs time and never the search.
const repositoryRoot = resolve(import.meta.dirname, "../..");
const git = gitPort(repositoryRoot);
const gh = ghPort(repositoryRoot);
const repository = process.env.GITHUB_REPOSITORY;
const ledgerDirectory = () =>
  mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "main-guard-ledgers-"));
const report = (label, action) => {
  const revert = action.revert === undefined ? "" : `, revert ${action.revert}`;
  process.stdout.write(
    `${label}: ${action.action}${action.cause ? ` (${action.cause})` : ""}${revert}\n`,
  );
  // The mark stands; a revert step that failed after it fails the run visibly.
  if (
    action.revert !== undefined &&
    !["opened", "main_guard_revert_conflict"].includes(action.revert)
  )
    process.exitCode = 1;
};
const search = () =>
  report(
    "main guard search",
    continueSearch({
      git,
      gh,
      repository,
      ledgerDirectory: ledgerDirectory(),
      now: new Date(),
    }),
  );

/** The search's commit under probe, whose probe run may wake this guard, or null. */
function pendingHead() {
  const read = readMainRed(git);
  if (read.status !== "read" || !read.marker.search) return null;
  return probedEntry(read.marker.search).commit;
}

/** Writes a stop that an earlier guard could not; the search goes on either way. */
function writeOwed() {
  try {
    writeOwedStop({ git, now: new Date() });
  } catch (error) {
    process.stdout.write(
      `::error title=The stop of every proof is not written::${error.message}. The mark of the red main keeps it, and the next guard tries again.\n`,
    );
    process.exitCode = 1;
  }
}

let environment = process.env;
let guardsPush = Boolean(process.env.RUN_ID);
if (process.env.DISPATCHED_RUN_ID) {
  const guarded = await awaitGuardedRun({
    gh,
    repository,
    runId: process.env.DISPATCHED_RUN_ID,
    probeCommit: pendingHead(),
    sleep,
  });
  if (guarded === null) {
    process.stdout.write("main guard: not a Code quality run the guard reads; nothing to guard\n");
    process.exit(0);
  }
  if (!guarded.probe) {
    // The guard reads the finished commit's workspace, as a `workflow_run` checkout gives it.
    if (git(["checkout", "--quiet", "--detach", guarded.HEAD_SHA]).status !== 0)
      throw new Error("main_guard_checkout_failed");
    environment = { ...process.env, ...guarded };
    guardsPush = true;
  }
}
if (guardsPush) {
  const action = runMainGuard({
    git,
    gh,
    repositoryRoot,
    environment,
    now: new Date(),
    ledgerDirectory: ledgerDirectory(),
  });
  report("main guard", action);
  if (action.wrongProofs) {
    const { cause, run } = action.wrongProofs;
    process.stdout.write(
      action.stopError === null
        ? `::warning title=Every proof is stopped::${cause} in run ${run}. Every run tests everything until the cause is repaired (ADR-1215).\n`
        : `::error title=The stop of every proof is not written::${action.stopError.message}. The mark of the red main keeps it, and the next guard tries again.\n`,
    );
    if (action.stopError !== null) process.exitCode = 1;
  }
  if (action.search)
    report(
      "main guard search start",
      startSearchBelow({ git, gh, repository, now: new Date() }, action.search.commit),
    );
}
writeOwed();
search();
