// Which test files a run has to run, because nothing proves that they still pass (ADR-1211). It is
// pure: the sets, and how an origin compares with the tested tree, arrive as data and ports.

/** Why a file runs although no comparison says so; else the reason is one of `PROOF_ENDED_BY`. */
export const NO_PROOF = {
  noRecord: "no_record",
  failedSince: "failed_since",
  failedOnMain: "failed_on_main",
  notCompared: "not_compared",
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
 * `{ proven: Map<file, run>, unproven: Map<file, { reason, detail }> }` of `files`. `sets`: from
 * `readProofSets`. `failedOnMain`: the files that failed on a red `main` below the tree.
 * `compare(origin)`: the comparison of an origin's tree with the tested one; it may throw.
 */
export function chooseByProofs({ files, sets, failedOnMain = [], compare }) {
  const origins = sets
    .flatMap(({ set }) => set.origins)
    .toSorted((left, right) => right.run - left.run);
  const failures = new Map();
  for (const { set } of sets)
    for (const [file, run] of set.failed)
      failures.set(file, Math.max(run, failures.get(file) ?? 0));
  const red = new Set(failedOnMain);

  function judge(file) {
    if (red.has(file)) return { reason: NO_PROOF.failedOnMain, detail: file };
    const passes = origins.filter(({ proofs }) => proofs.has(file));
    if (passes.length === 0) return { reason: NO_PROOF.noRecord, detail: file };
    const failed = failures.get(file) ?? 0;
    const later = passes.filter(({ run }) => run > failed);
    if (later.length === 0) return { reason: NO_PROOF.failedSince, detail: String(failed) };
    let first = null;
    for (const origin of later) {
      const end = endOf(origin, origin.proofs.get(file), compare);
      if (end === null) return { run: origin.run };
      first ??= end;
    }
    return first;
  }

  const proven = new Map();
  const unproven = new Map();
  for (const file of files) {
    const { run, ...end } = judge(file);
    if (run === undefined) unproven.set(file, end);
    else proven.set(file, run);
  }
  return { proven, unproven };
}
