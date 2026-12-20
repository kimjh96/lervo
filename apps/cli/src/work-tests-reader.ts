// ADR-0859: the reader of `tests` role checks. Each check is judged on the work's commit from the
// test runs recorded for the work under that check's ID, read from the work run store and never
// from a forge: the latest such run of that exact commit, with the checkout unchanged for the whole
// run, decides, passed when it exited 0 and failed otherwise. A run recorded for another check is
// no evidence for this one. No commit, no run recorded for the check, and no run of the commit with
// the checkout unchanged are each `unknown` with their own reason.
import type { RoleCheckReader, RoleCheckReading } from "@lervo/roles";
import type { RoleEvaluationCheck } from "@lervo/schemas";

import type { TestRun, TestRuns } from "./work-test-runs.js";

/** Why a `tests` check has its status. */
export const TEST_RUN_REASONS = {
  /** The work names no commit to judge. */
  noCommit: "test_run_no_commit",
  /** No test run was recorded for the work under the check's ID. */
  unrecorded: "test_run_unrecorded",
  /** Runs were recorded, but none ran the work's commit with the checkout unchanged. */
  otherCommit: "test_run_other_commit",
  passed: "test_run_passed",
  failed: "test_run_failed",
} as const;

/** What the reader reads, replaceable in tests. */
export interface TestRunReaderPorts {
  testRuns(itemId: string): Promise<TestRuns>;
  /** The full commit `commit` names; throws when Git cannot tell, such as an unknown commit. */
  fullCommit(commit: string): Promise<string>;
}

/** The work a `tests` check is judged for: its record and the commit it names. */
export interface TestRunSubject {
  readonly itemId: string;
  readonly commit: string | null;
}

const outcomeOf = (run: TestRun) =>
  run.exitCode === null ? `ended by ${run.signal ?? "a signal"}` : `exited ${run.exitCode}`;

/** What one run said, as evidence. */
export function testRunEvidence(run: TestRun) {
  const command = run.command.length === 0 ? "a program" : run.command.join(" ");
  const checkout = run.unchanged ? "" : " with the checkout changed during the run";
  return {
    ref: `test-run:${run.itemId}@${run.at}`,
    said: `${command} on ${run.commit.slice(0, 12)}${checkout} ${outcomeOf(run)}`,
  };
}

/**
 * The reader for one piece of work. The work's runs, and the full commit it names, are read once
 * for all its `tests` checks; each check reads only the runs recorded under its own ID.
 */
export function testsReader(subject: TestRunSubject, ports: TestRunReaderPorts): RoleCheckReader {
  let recorded: Promise<TestRuns> | null = null;
  let full: Promise<string> | null = null;
  return (check) =>
    readTests(check, {
      commit: subject.commit === null ? null : () => (full ??= ports.fullCommit(subject.commit!)),
      recorded: () => (recorded ??= ports.testRuns(subject.itemId)),
    });
}

async function readTests(
  { checkId }: RoleEvaluationCheck,
  read: {
    readonly commit: (() => Promise<string>) | null;
    readonly recorded: () => Promise<TestRuns>;
  },
): Promise<RoleCheckReading> {
  const unknown = (reason: string, detail?: string): RoleCheckReading => ({
    status: "unknown",
    reason,
    evidence: [],
    ...(detail === undefined ? {} : { detail }),
  });
  if (read.commit === null) return unknown(TEST_RUN_REASONS.noCommit);
  const { runs: all, skipped } = await read.recorded();
  const runs = all.filter((run) => run.checkId === checkId);
  const notes = [
    ...(all.length > runs.length
      ? [`${all.length - runs.length} run(s) recorded for other checks`]
      : []),
    ...(skipped === 0 ? [] : [`${skipped} recorded line(s) did not read`]),
  ];
  const noted = (detail?: string) => {
    const said = [...(detail === undefined ? [] : [detail]), ...notes];
    return said.length === 0 ? undefined : said.join("; ");
  };
  if (runs.length === 0) return unknown(TEST_RUN_REASONS.unrecorded, noted());
  const commit = await read.commit();
  const ofCommit = runs.filter((run) => run.commit === commit);
  const decisive = ofCommit.filter((run) => run.unchanged);
  const run = decisive.at(-1);
  const changed = ofCommit.length - decisive.length;
  const changedNote = changed === 0 ? [] : [`${changed} run(s) of it with the checkout changed`];
  if (run === undefined) {
    const other = runs.length - ofCommit.length;
    return unknown(
      TEST_RUN_REASONS.otherCommit,
      noted(
        [
          `${runs.length} run(s), none of ${commit.slice(0, 12)} with the checkout unchanged`,
          ...(other === 0 ? [] : [`${other} of other commits`]),
          ...changedNote,
        ].join("; "),
      ),
    );
  }
  const detail = noted(changedNote.length === 0 ? undefined : changedNote.join("; "));
  return {
    status: run.exitCode === 0 ? "passed" : "failed",
    reason: run.exitCode === 0 ? TEST_RUN_REASONS.passed : TEST_RUN_REASONS.failed,
    evidence: [testRunEvidence(run)],
    ...(detail === undefined ? {} : { detail }),
  };
}
