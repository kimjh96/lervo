// What a run of every test on `main` says of the proofs when its tests failed twice (ADR-1215). The
// guard takes it from the run and hands it to the stop.
import { validTestFile } from "./ci-test-selection.mjs";

/** Why proofs are stopped. */
export const STOPPED_BY = {
  /** A test file failed twice on `main` although a proof said that it still passes. */
  missed: "proof_missed",
  /** Tests failed twice on `main`, and nobody can say whether a proof stood for them. */
  unjudged: "proof_unjudged",
};
const COMMIT = /^[0-9a-f]{40}$/u;
/** A finding names what one person reads; the run it names holds every miss. */
const MAXIMUM_MISSED = 64;

const validMiss = (miss) => validTestFile(miss?.file) && Number.isSafeInteger(miss.run);

/** Whether `value` is `{ cause, missed, commit, run }`, a finding of `run` at `commit`. */
export const isFinding = (value) =>
  Object.values(STOPPED_BY).includes(value?.cause) &&
  COMMIT.test(value.commit ?? "") &&
  Number.isSafeInteger(value.run) &&
  Array.isArray(value.missed) &&
  value.missed.every(validMiss);

/**
 * `standing` with what `found` adds: its files, and the stronger cause. `newer`: whether the commit of
 * `found` is above the other one.
 */
export function joinFindings(standing, found, newer) {
  const known = new Set(standing.missed.map(({ file }) => file));
  const added = found.missed.filter(({ file }) => !known.has(file));
  return {
    ...standing,
    cause: [standing, found].some(({ cause }) => cause === STOPPED_BY.missed)
      ? STOPPED_BY.missed
      : STOPPED_BY.unjudged,
    missed: [...standing.missed, ...added].slice(0, MAXIMUM_MISSED),
    commit: newer ? found.commit : standing.commit,
  };
}

/**
 * The finding of `run` at `commit`, or `null` when no proof stood for a failed file. `misses`: its
 * `missesRecord`, or `null`. `decides`: whether proofs keep tests from running; only then does it
 * matter that nobody can tell.
 */
export function proofsFoundWrong({ misses, attempt, decides, commit, run }) {
  const ofAttempt = misses?.attempt === attempt ? misses : null;
  const missed = (ofAttempt?.missed ?? []).slice(0, MAXIMUM_MISSED);
  if (missed.length > 0) return { cause: STOPPED_BY.missed, missed, commit, run };
  return decides && !ofAttempt?.complete
    ? { cause: STOPPED_BY.unjudged, missed, commit, run }
    : null;
}
