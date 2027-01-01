// The stop of every proof after a missed one (ADR-1183, decision 10; ADR-1215). A miss shows that the
// records lack some kind of input, and no machine can tell which. So until a person has repaired the
// cause, no older pass stands for any test.
import { contains, readMainRed } from "./main-red-marker.mjs";
import { readMarkerRef, writeMarkerRef } from "./marker-ref.mjs";
import { isFinding, joinFindings } from "./proof-finding.mjs";

export const PROOF_STOP_REF = "refs/lervo/proof-stops";
const PROOF_STOP_FILE = "proof-stop.json";
const SCHEMA_VERSION = 1;
const COMMIT = /^[0-9a-f]{40}$/u;
const REJECTED = "proof_stop_push_rejected";
/** A write leases the stop it read; a lost race reads and decides again. */
const WRITE_ATTEMPTS = 3;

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
    isFinding(value) &&
    !Number.isNaN(Date.parse(value.at ?? "")) &&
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

const standingFor = ({ cause, run }) => ({ detail: `${cause} ${run}`, read: true });

/** The stop that only the mark of a red `main` holds, since the guard could not write it. */
function owedStop(git) {
  const { status, marker } = readMainRed(git);
  if (status === "none") return null;
  if (status !== "read") return { detail: "main_red_unreadable", read: false };
  return marker.unwrittenStop === undefined ? null : standingFor(marker.unwrittenStop);
}

/**
 * What stands against the proofs of a run of `revision`: `null`, or `{ detail, read }`, a code and
 * whether the stop could be read. A stop that is still to be written stands as a written one does.
 */
export function proofStopFor(git, revision) {
  const { status, marker: stop } = readProofStop(git);
  const standing = status === "read" && !repairedIn(git, stop, revision);
  if (standing) return standingFor(stop);
  const owed = owedStop(git);
  if (owed?.read) return owed;
  return status === "unreadable" ? { detail: "proof_stop_unreadable", read: false } : owed;
}

/** The stop after `found`; one that already stands for its commit keeps its time and its run. */
function stopAfter({ git, found, at, standing }) {
  if (standing === null || repairedIn(git, standing, found.commit))
    return { schemaVersion: SCHEMA_VERSION, ...found, at, repairedBy: null };
  return joinFindings(standing, found, contains(git, standing.commit, found.commit) === true);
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

/** Stops every proof for `found`, from `proofsFoundWrong`. Doing it again changes nothing. */
export const stopProofs = (git, { found, now }) =>
  rewrite(git, (standing) => stopAfter({ git, found, at: now.toISOString(), standing }));

/** Ends the stop for each tree that holds `commit`, which repaired its cause on `mainRef`. */
export function endProofStop(git, { commit, mainRef }) {
  if (contains(git, commit, mainRef) !== true)
    throw new Error(
      `proof_stop_repair_not_on_main: ${commit} is not on main. Land the repair first, then name its commit.`,
    );
  return rewrite(git, (stop) => {
    if (stop === null)
      throw new Error("proof_stop_absent: no proof is stopped, so there is nothing to end.");
    if (contains(git, commit, stop.commit) !== false)
      throw new Error(
        `proof_stop_repair_too_old: the run that missed already held ${commit}. Name a later commit of main that repaired the cause.`,
      );
    return { ...stop, repairedBy: commit };
  });
}
