// The stop of every proof after a missed one (ADR-1183, decision 10; ADR-1215). A miss shows that the
// records lack some kind of input, and no machine can tell which. So until a person has repaired the
// cause, no older pass stands for any test.
import { validTestFile } from "./ci-test-selection.mjs";
import { contains } from "./main-red-marker.mjs";
import { readMarkerRef, writeMarkerRef } from "./marker-ref.mjs";

export const PROOF_STOP_REF = "refs/lervo/proof-stops";
const PROOF_STOP_FILE = "proof-stop.json";
const SCHEMA_VERSION = 1;
/** Why proofs are stopped. */
export const STOPPED_BY = {
  /** A test file failed twice on `main` although a proof said that it still passes. */
  missed: "proof_missed",
  /** Tests failed twice on `main`, and nobody can say whether a proof stood for them. */
  unjudged: "proof_unjudged",
};
const COMMIT = /^[0-9a-f]{40}$/u;
/** A stop names what one person reads; the run it names holds every miss. */
const MAXIMUM_MISSED = 64;
const REJECTED = "proof_stop_push_rejected";
/** A write leases the stop it read; a lost race reads and decides again. */
const WRITE_ATTEMPTS = 3;

const validMiss = (miss) => validTestFile(miss?.file) && Number.isSafeInteger(miss.run);

/** The stop in `text`, or `null` when it is not one that this module wrote. */
export function parseProofStop(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const valid =
    value?.schemaVersion === SCHEMA_VERSION &&
    Object.values(STOPPED_BY).includes(value.cause) &&
    COMMIT.test(value.commit ?? "") &&
    Number.isSafeInteger(value.run) &&
    !Number.isNaN(Date.parse(value.at ?? "")) &&
    Array.isArray(value.missed) &&
    value.missed.every(validMiss) &&
    (value.repairedBy === null || COMMIT.test(value.repairedBy ?? ""));
  return valid ? value : null;
}

const MARK = { ref: PROOF_STOP_REF, file: PROOF_STOP_FILE, parse: parseProofStop };
export const readProofStop = (git) => readMarkerRef(git, MARK);

const write = (git, stop, previous) =>
  writeMarkerRef(git, MARK, {
    marker: stop,
    parent: stop.commit,
    message: `proof stop: ${stop.cause} in run ${stop.run}`,
    previous,
    unwritable: "proof_stop_unwritable",
    rejected: REJECTED,
  });

/** Whether `stop` is over for `revision`. What Git cannot tell leaves it standing. */
const repairedIn = (git, { repairedBy }, revision) =>
  repairedBy !== null && contains(git, repairedBy, revision) === true;

/**
 * What stands against the proofs of a run of `revision`: `null`, or `{ detail, at }`, a code and the
 * time from which a choice knew it. `at` is `null` when the stop does not read.
 */
export function proofStopFor(git, revision) {
  const { status, marker: stop } = readProofStop(git);
  if (status === "none") return null;
  if (status !== "read") return { detail: "proof_stop_unreadable", at: null };
  return repairedIn(git, stop, revision)
    ? null
    : { detail: `${stop.cause} ${stop.run}`, at: stop.at };
}

/**
 * The stop after `found` at `commit`. One that already stands for that commit keeps its time, since
 * every choice since then took no proof, and only names more files.
 */
function stopAfter({ git, found, commit, run, at, standing }) {
  if (standing === null || repairedIn(git, standing, commit))
    return { schemaVersion: SCHEMA_VERSION, ...found, commit, run, at, repairedBy: null };
  const known = new Set(standing.missed.map(({ file }) => file));
  const added = found.missed.filter(({ file }) => !known.has(file));
  return { ...standing, missed: [...standing.missed, ...added].slice(0, MAXIMUM_MISSED) };
}

/** Tries `change(stop)` on the stop as it stands, again after a lost race. */
function rewrite(git, change) {
  for (let attempt = 1; ; attempt += 1) {
    const { status, marker = null, commit = null } = readProofStop(git);
    if (status === "unreadable")
      throw new Error(
        `proof_stop_unreadable: ${PROOF_STOP_REF} does not read, so every test runs. Read it with git, then delete or repair it.`,
      );
    const next = change(marker);
    try {
      write(git, next, commit);
      return next;
    } catch (error) {
      if (error.message !== REJECTED || attempt >= WRITE_ATTEMPTS) throw error;
    }
  }
}

/** Stops every proof for what `found`, `{ cause, missed }`, says of `run` at `commit`. */
export const stopProofs = (git, { found, commit, run, now }) =>
  rewrite(git, (standing) =>
    stopAfter({
      git,
      found: { ...found, missed: found.missed.slice(0, MAXIMUM_MISSED) },
      commit,
      run,
      at: now.toISOString(),
      standing,
    }),
  );

/** Ends the stop for each tree that holds `commit`, which repaired its cause on `mainRef`. */
export function endProofStop(git, { commit, mainRef }) {
  if (contains(git, commit, mainRef) !== true)
    throw new Error(
      `proof_stop_repair_not_on_main: ${commit} is not on main. Land the repair first, then name its commit.`,
    );
  return rewrite(git, (stop) => {
    if (stop === null)
      throw new Error("proof_stop_absent: no proof is stopped, so there is nothing to end.");
    return { ...stop, repairedBy: commit };
  });
}

/**
 * What a run of every test on `main`, whose tests failed twice, says of the proofs: `{ cause, missed }`,
 * or `null` when no proof stood for a failed file. `misses`: its `missesRecord`, or `null`. `decides`:
 * whether proofs keep tests from running; only then does it matter that nobody can tell.
 */
export function proofsFoundWrong({ misses, attempt, decides }) {
  const ofAttempt = misses?.attempt === attempt ? misses : null;
  if (ofAttempt?.missed.length > 0) return { cause: STOPPED_BY.missed, missed: ofAttempt.missed };
  return decides && !ofAttempt?.complete ? { cause: STOPPED_BY.unjudged, missed: [] } : null;
}
