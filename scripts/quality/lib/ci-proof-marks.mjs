// Joins what a sweep's jobs left with the failures that wait for it (ADR-1183, step 3).
import { PROOF_UNKNOWN } from "./ci-proof-failures.mjs";
import { createProofComparison } from "./ci-proof-comparison.mjs";
import { compareTrees } from "./ci-proof-trees.mjs";
import { MAXIMUM_ASKED, TRY_FAILED } from "./ci-proof-tries.mjs";

const outcomesOf = (tried, file) =>
  (tried?.runs ?? []).flatMap(({ proofs }) => {
    const proof = proofs.get(file);
    return proof === undefined ? [] : [{ result: proof.result, failures: proof.failures }];
  });

/** Why the environment ends a proof, or `null`. */
export const environmentChange = (before, after) =>
  before === after ? null : `${before} is ${after}`;

/**
 * What ended the proof that `pass` gives for the tree of `entry`. The record comes from a run of the
 * file on that tree again; the tools are those of the run that passed it then.
 */
function markPass({ entry, pass, tried, root, entries, builders }) {
  if (tried?.runs === undefined) return { unknown: tried?.code ?? PROOF_UNKNOWN.notTried };
  const passed = tried.runs.find(({ proofs }) => proofs.get(entry.file)?.result === "passed");
  if (passed === undefined) return { unknown: PROOF_UNKNOWN.failsThere };
  const proof = passed.proofs.get(entry.file);
  if (proof.modules === null) return { unknown: PROOF_UNKNOWN.unrecorded };
  if (passed.setup === null) return { unknown: PROOF_UNKNOWN.setupUnrecorded };
  const comparison = createProofComparison({
    trees: compareTrees(root, pass.tree, entry.tree),
    outputs: passed.outputs,
    setup: passed.setup,
    entries,
    builders,
  });
  const environmentChanged = environmentChange(pass.runtime, entry.runtime);
  return { endedBy: comparison.endedBy({ ...proof, environmentChanged }) };
}

/**
 * `entry` with the outcomes of its trees and the mark of each pass. A job that left nothing is asked
 * for again, `MAXIMUM_ASKED` times in all, and until then the entry stays as it was.
 */
export function joinTries({ entry, tries, root, entries, builders }) {
  const tried = tries.get(entry.tree);
  const leftNothing = tried === undefined || tried.code === TRY_FAILED.cutOff;
  if (leftNothing && entry.asked < MAXIMUM_ASKED) return entry;
  const passes = entry.passes.map((pass) => ({
    ...pass,
    outcomes: outcomesOf(tries.get(pass.tree), entry.file),
    ...markPass({ entry, pass, tried: tries.get(pass.tree), root, entries, builders }),
  }));
  return { ...entry, failed: outcomesOf(tried, entry.file), passes };
}

const secondsOf = ({ durationMs, collectMs }) => (durationMs + collectMs) / 1_000;

/**
 * What proofs by functions would have run between two whole runs of `main`. Both passed every file
 * counted here, so each one marked to run is a false mark. `before`: that run's proofs by shard.
 */
export function falseMarks({ before, after, trees, entries, builders, environmentChanged }) {
  const counts = { files: 0, seconds: 0, marked: 0, markedSeconds: 0, unrecorded: 0, reasons: {} };
  for (const { outputs, setup, proofs } of before) {
    const comparison = createProofComparison({ trees, outputs, setup, entries, builders });
    for (const proof of proofs.values()) {
      if (proof.result !== "passed" || after.get(proof.file)?.result !== "passed") continue;
      const seconds = secondsOf(proof);
      counts.files += 1;
      counts.seconds += seconds;
      if (proof.modules === null) counts.unrecorded += 1;
      const causes = comparison.endedBy({ ...proof, environmentChanged });
      if (causes.length === 0) continue;
      counts.marked += 1;
      counts.markedSeconds += seconds;
      for (const { reason } of causes) counts.reasons[reason] = (counts.reasons[reason] ?? 0) + 1;
    }
  }
  return {
    ...counts,
    seconds: Math.round(counts.seconds),
    markedSeconds: Math.round(counts.markedSeconds),
  };
}
