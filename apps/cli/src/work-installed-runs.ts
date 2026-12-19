// ADR-0851: the runs of an installed release recorded as evidence for one piece of work, kept in
// the work run store (`work-run-store.ts`) under their own directory.
import {
  appendWorkRun,
  CHECK_ID,
  FULL_COMMIT,
  isText,
  readWorkRuns,
  type WorkRunKind,
  type WorkRuns,
} from "./work-run-store.js";

export const WORK_INSTALLED_RUNS_DIRECTORY = ".lervo/state/work/installed-runs";

/**
 * One run of the installed CLI. It keeps the leading command words and a digest of the whole
 * argument list, never the arguments, whose values may be private; and no output.
 */
export interface InstalledRun {
  at: string;
  itemId: string;
  /** The `installed_app` check of the worker's role the run is evidence for. */
  checkId: string;
  agentId: string;
  product: "cli";
  version: string;
  tag: string;
  /** The full commit the installed release was built from. */
  revision: string;
  /** Up to three leading lowercase words of the arguments, such as `knowledge query`. */
  command: string[];
  /** sha256 of the JSON argument list. */
  argumentsDigest: string;
  /** The exit code, or null when a signal ended the run. */
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
}

/** What one item's file holds that reads, and how many lines did not read. */
export type InstalledRuns = WorkRuns<InstalledRun>;

function runOf(value: unknown, itemId: string): InstalledRun | null {
  const entry = value as Record<string, unknown> | null;
  if (
    !isText(entry?.at) ||
    !Number.isFinite(Date.parse(entry.at)) ||
    entry.itemId !== itemId ||
    typeof entry.checkId !== "string" ||
    !CHECK_ID.test(entry.checkId) ||
    !isText(entry.agentId) ||
    entry.product !== "cli" ||
    !isText(entry.version) ||
    entry.tag !== `v${entry.version}` ||
    typeof entry.revision !== "string" ||
    !FULL_COMMIT.test(entry.revision) ||
    !Array.isArray(entry.command) ||
    !entry.command.every(isText) ||
    !isText(entry.argumentsDigest) ||
    (entry.exitCode !== null && !Number.isInteger(entry.exitCode)) ||
    (entry.signal !== null && !isText(entry.signal)) ||
    typeof entry.durationMs !== "number"
  )
    return null;
  return entry as unknown as InstalledRun;
}

const INSTALLED_RUNS: WorkRunKind<InstalledRun> = {
  directory: WORK_INSTALLED_RUNS_DIRECTORY,
  parse: runOf,
};

/** Appends one run to its item's file in the work run store. */
export function recordInstalledRun(root: string, run: InstalledRun): Promise<void> {
  return appendWorkRun(root, INSTALLED_RUNS, run.itemId, run.at, run);
}

/** The runs recorded for one item, oldest first; a file that cannot be read whole throws. */
export function readInstalledRuns(root: string, itemId: string): Promise<InstalledRuns> {
  return readWorkRuns(root, INSTALLED_RUNS, itemId);
}
