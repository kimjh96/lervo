// ADR-0859: the test runs recorded as evidence for one piece of work, kept in the work run store
// (`work-run-store.ts`) under their own directory. Each run names the commit it tested and whether
// the checkout stayed on it, with no tracked file changed, for the whole run.
import {
  appendWorkRun,
  CHECK_ID,
  FULL_COMMIT,
  isText,
  readWorkRuns,
  type WorkRunKind,
  type WorkRuns,
} from "./work-run-store.js";

export const WORK_TEST_RUNS_DIRECTORY = ".lervo/state/work/test-runs";

/**
 * One test run. It keeps the leading command words and a digest of the whole argument list, never
 * the arguments, whose values may be private; and no output.
 */
export interface TestRun {
  at: string;
  itemId: string;
  /** The `tests` check of the worker's role the run is evidence for. */
  checkId: string;
  agentId: string;
  /** The full commit HEAD named when the run started. */
  commit: string;
  /**
   * Whether HEAD named the same commit and no tracked file differed from it, both before and after
   * the run. A run that ends with either changed tested no single commit.
   */
  unchanged: boolean;
  /** Up to three leading lowercase words of the program and its arguments, such as `pnpm exec`. */
  command: string[];
  /** sha256 of the JSON argument list, the program included. */
  argumentsDigest: string;
  /** The exit code, or null when a signal ended the run. */
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
}

/** What one item's file holds that reads, and how many lines did not read. */
export type TestRuns = WorkRuns<TestRun>;

function testRunOf(value: unknown, itemId: string): TestRun | null {
  const entry = value as Record<string, unknown> | null;
  if (
    !isText(entry?.at) ||
    !Number.isFinite(Date.parse(entry.at)) ||
    entry.itemId !== itemId ||
    typeof entry.checkId !== "string" ||
    !CHECK_ID.test(entry.checkId) ||
    !isText(entry.agentId) ||
    typeof entry.commit !== "string" ||
    !FULL_COMMIT.test(entry.commit) ||
    typeof entry.unchanged !== "boolean" ||
    !Array.isArray(entry.command) ||
    !entry.command.every(isText) ||
    !isText(entry.argumentsDigest) ||
    (entry.exitCode !== null && !Number.isInteger(entry.exitCode)) ||
    (entry.signal !== null && !isText(entry.signal)) ||
    typeof entry.durationMs !== "number"
  )
    return null;
  return entry as unknown as TestRun;
}

const TEST_RUNS: WorkRunKind<TestRun> = {
  directory: WORK_TEST_RUNS_DIRECTORY,
  parse: testRunOf,
};

/** Appends one run to its item's file in the work run store. */
export function recordTestRun(root: string, run: TestRun): Promise<void> {
  return appendWorkRun(root, TEST_RUNS, run.itemId, run.at, run);
}

/** The runs recorded for one item, oldest first; a file that cannot be read whole throws. */
export function readTestRuns(root: string, itemId: string): Promise<TestRuns> {
  return readWorkRuns(root, TEST_RUNS, itemId);
}
