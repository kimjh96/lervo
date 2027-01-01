// Makes the choice by proofs for the tree that is checked out (ADR-1211).
import { chooseByProofs } from "./ci-proof-choice.mjs";
import { createProofComparison } from "./ci-proof-comparison.mjs";
import { environmentChange } from "./ci-proof-marks.mjs";
import { proofPlaces } from "./ci-proof-places.mjs";
import { endsOf } from "./ci-proof-set.mjs";
import { compareTrees } from "./ci-proof-trees.mjs";

/**
 * The comparison of an origin's tree with `tree`, made once for each origin. It throws when it cannot
 * be, and then again for each of the origin's files without asking Git or GitHub another time.
 */
export function originComparisons({ root, git, tree, runtime, entries, builders }) {
  const trees = new Map();
  const made = new Map();
  function treesSince(origin) {
    if (!trees.has(origin.tree)) {
      const here = git.reaches(origin, origin.head);
      trees.set(origin.tree, here ? compareTrees(root, origin.tree, tree) : null);
    }
    const compared = trees.get(origin.tree);
    if (compared === null) throw new Error(`the tree of run ${origin.run} is gone`);
    return compared;
  }
  function comparisonOf(origin) {
    const { endedBy } = createProofComparison({
      trees: treesSince(origin),
      outputs: origin.outputs,
      setup: origin.setup,
      entries,
      builders,
    });
    const environmentChanged = environmentChange(origin.runtime, runtime);
    return { endedBy: (proof) => endedBy({ ...proof, environmentChanged }) };
  }
  return (origin) => {
    if (!made.has(origin)) {
      try {
        made.set(origin, { comparison: comparisonOf(origin) });
      } catch (error) {
        made.set(origin, { error });
      }
    }
    const { comparison, error } = made.get(origin);
    if (error !== undefined) throw error;
    return comparison;
  };
}

/** What the set of this run carries on: each proof that holds, and what ended others in `sets`. */
function carriedFrom(sets, { proven }) {
  const held = new Map();
  for (const [file, origin] of proven) {
    if (!held.has(origin)) held.set(origin, new Map());
    held.get(origin).set(file, origin.proofs.get(file));
  }
  return {
    origins: [...held].map(([origin, proofs]) => ({ ...origin, proofs })),
    ...endsOf(sets.map(({ set }) => set)),
  };
}

/**
 * `{ sets, choice, carried }` for a run of `head` on `branch` that tests `tested`. `readSets(places)` and
 * `readRed()` reach outside; the latter answers the files that failed on a red `main` below the tree,
 * or `null` when they cannot stand for its failure, which proves nothing. `readStop()` answers why no
 * proof counts now, or `null`. In both cases no set is read, so `carried` is `null` too, and the set of
 * this run counts passes only from itself.
 */
export async function makeProofChoice({
  root,
  git,
  branch,
  head,
  tested,
  runtime,
  entries,
  builders,
  files,
  readSets,
  readRed,
  readStop,
}) {
  const red = readRed();
  const stopped = readStop();
  const mayProve = red !== null && stopped === null;
  const sets = !mayProve ? [] : await readSets(proofPlaces({ git, branch, head, tested }));
  const compare = originComparisons({ root, git, tree: tested.tree, runtime, entries, builders });
  const choice = chooseByProofs({ files, sets, failedOnMain: red ?? [], compare, stopped });
  return { sets, choice, carried: mayProve ? carriedFrom(sets, choice) : null };
}
