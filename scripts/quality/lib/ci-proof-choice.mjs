// Which test files a run has to run, because nothing proves that they still pass (ADR-1211). It is
// pure: the sets, and how an origin compares with the tested tree, arrive as data and ports.
import { endsOf } from "./ci-proof-set.mjs";

/** Why a file runs although no comparison says so; else the reason is one of `PROOF_ENDED_BY`. */
export const NO_PROOF = {
  noRecord: "no_record",
  failedSince: "failed_since",
  unreadSince: "unread_since",
  failedOnMain: "failed_on_main",
  notCompared: "not_compared",
  stopped: "proofs_stopped",
};

/** Why `proof` does not hold, or `null`. What cannot be compared proves nothing. */
function endOf(origin, proof, compare) {
  try {
    return compare(origin).endedBy(proof)[0] ?? null;
  } catch (error) {
    return { reason: NO_PROOF.notCompared, detail: error.message };
  }
}

/**
 * `{ proven: Map<file, origin>, unproven: Map<file, { reason, detail }> }` of `files`. `sets`: from
 * `readProofSets`. `failedOnMain`: the files that failed on a red `main` below the tree.
 * `compare(origin)`: the comparison of an origin's tree with the tested one; it may throw.
 * `stopped`: why no proof counts now (ADR-1214), or `null`.
 */
export function chooseByProofs({ files, sets, failedOnMain = [], compare, stopped = null }) {
  const origins = sets
    .flatMap(({ set }) => set.origins)
    .toSorted((left, right) => right.run - left.run);
  const { failed: failures, countsFrom } = endsOf(sets.map(({ set }) => set));
  const red = new Set(failedOnMain);

  function judge(file) {
    if (stopped !== null) return { reason: NO_PROOF.stopped, detail: stopped };
    if (red.has(file)) return { reason: NO_PROOF.failedOnMain, detail: file };
    const passes = origins.filter(({ proofs }) => proofs.has(file));
    if (passes.length === 0) return { reason: NO_PROOF.noRecord, detail: file };
    const counted = passes.filter(({ run }) => run >= countsFrom);
    if (counted.length === 0) return { reason: NO_PROOF.unreadSince, detail: String(countsFrom) };
    const failed = failures.get(file) ?? 0;
    const later = counted.filter(({ run }) => run > failed);
    if (later.length === 0) return { reason: NO_PROOF.failedSince, detail: String(failed) };
    let first = null;
    for (const origin of later) {
      const end = endOf(origin, origin.proofs.get(file), compare);
      if (end === null) return { origin };
      first ??= end;
    }
    return first;
  }

  const proven = new Map();
  const unproven = new Map();
  for (const file of files) {
    const { origin, ...end } = judge(file);
    if (origin === undefined) unproven.set(file, end);
    else proven.set(file, origin);
  }
  return { proven, unproven };
}
