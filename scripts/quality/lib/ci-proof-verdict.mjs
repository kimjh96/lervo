// What one failure says of proofs by functions (ADR-1183, step 3). Pure: the verdict on the failure
// comes from its own runs and its repair, and never from the marks.
import { PROOF_UNKNOWN } from "./ci-proof-failures.mjs";
import { sameCiTestFailure } from "./ci-test-failure.mjs";

/** How often each tree runs a file again. A rare unsteady test can still fail or pass every time. */
export const TIMES = 3;

export const VERDICT = {
  /** A later change made the test pass. */
  repaired: "repaired",
  /** The test also fails where it had passed. */
  unsteady: "unsteady",
  /** Nothing here tells; a person settles it from the failure and its repair. */
  undecided: "undecided",
  /** Waits for a later run in which the test passes. */
  waiting: "waiting",
  unknown: "unknown",
};

/** What step 4 would have done with the failed file. */
export const MARK = { runs: "runs", skipped: "skipped", unknown: "unknown" };

const failedIn = (outcomes) => outcomes.filter(({ result }) => result === "failed");

/**
 * `failed`: the file's outcomes on the failed tree. `passed`: those on each tree where it had
 * passed. `repair`: the later run that passes, or `null`. `waits`: whether one may still come.
 */
export function settleFailure({ failures, failed, passed, repair, waits }) {
  if (failed.length < TIMES) return { verdict: VERDICT.unknown, reason: PROOF_UNKNOWN.notTried };
  if (failedIn(failed).length === TIMES) {
    if (repair !== null) return { verdict: VERDICT.repaired };
    return waits
      ? { verdict: VERDICT.waiting }
      : { verdict: VERDICT.unknown, reason: PROOF_UNKNOWN.notRepaired };
  }
  const sameThere = failedIn(passed.flat()).some((outcome) =>
    sameCiTestFailure(outcome.failures, failures),
  );
  return { verdict: sameThere ? VERDICT.unsteady : VERDICT.undecided };
}

/**
 * The mark of a failure from its passes: each has `endedBy`, the changes that ended it, or
 * `unknown`. One pass that holds is enough to skip the file, and an unknown one may be that pass.
 */
export function markFailure({ unknown, passes }) {
  if (unknown !== undefined) return { mark: MARK.unknown, reason: unknown };
  if (passes.length === 0) return { mark: MARK.unknown, reason: PROOF_UNKNOWN.noPass };
  const holding = passes.find(({ endedBy }) => endedBy?.length === 0);
  if (holding !== undefined) return { mark: MARK.skipped, by: holding.run };
  const unseen = passes.find((pass) => pass.unknown !== undefined);
  return unseen === undefined
    ? { mark: MARK.runs }
    : { mark: MARK.unknown, reason: unseen.unknown };
}

const TEST_EDITED = "test_file_changed";
/** A file that the failed change edited reruns without any record of functions. */
const editsTest = ({ passes }) =>
  passes.length > 0 &&
  passes.every(({ endedBy }) => endedBy?.some(({ reason }) => reason === TEST_EDITED));

const tally = (values) => {
  const counts = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
};

/**
 * Whether the file would have been skipped although nothing settled its failure: no repair is known,
 * or its own tree did not run it often enough. An undecided one is left out, for its mark is withheld.
 */
const skippedUnsettled = ({ verdict, mark }) =>
  mark.mark === MARK.skipped && (verdict === VERDICT.waiting || verdict === VERDICT.unknown);

/** What the step is done by: `entries` are failures with their `verdict` and `mark`. */
export function countFailures(entries) {
  const repaired = entries.filter(({ verdict }) => verdict === VERDICT.repaired);
  const counted = repaired.filter((entry) => !editsTest(entry));
  const marked = (group, mark) => group.filter((entry) => entry.mark.mark === mark);
  const unsteady = entries.filter(({ verdict }) => verdict === VERDICT.unsteady);
  return {
    failures: entries.length,
    verdicts: tally(entries.map(({ verdict }) => verdict)),
    repaired: {
      marked: marked(counted, MARK.runs).length,
      missed: marked(counted, MARK.skipped).map(({ id }) => id),
      unknown: tally(marked(counted, MARK.unknown).map(({ mark }) => mark.reason)),
      testEdited: repaired.length - counted.length,
    },
    skippedUnsettled: entries
      .filter(skippedUnsettled)
      .map(({ id, verdict, reason }) => ({ id, why: reason ?? verdict })),
    unsteady: tally(unsteady.map(({ mark }) => mark.mark)),
    unknownVerdicts: tally(
      entries.flatMap(({ verdict, reason }) => (verdict === VERDICT.unknown ? [reason] : [])),
    ),
  };
}
