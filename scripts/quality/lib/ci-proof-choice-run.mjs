// Makes the choice by proofs for the tree that is checked out (ADR-1211).
import { chooseByProofs } from "./ci-proof-choice.mjs";
import { createProofComparison } from "./ci-proof-comparison.mjs";
import { environmentChange } from "./ci-proof-marks.mjs";
import { proofPlaces } from "./ci-proof-places.mjs";
import { compareTrees } from "./ci-proof-trees.mjs";

/** The comparison of an origin's tree with `tree`, made once for each origin; it throws when it cannot be. */
export function originComparisons({ root, git, tree, runtime, entries }) {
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
  return (origin) => {
    if (!made.has(origin)) {
      const { endedBy } = createProofComparison({
        trees: treesSince(origin),
        outputs: origin.outputs,
        entries,
      });
      const environmentChanged = environmentChange(origin.runtime, runtime);
      made.set(origin, { endedBy: (proof) => endedBy({ ...proof, environmentChanged }) });
    }
    return made.get(origin);
  };
}

/**
 * `{ sets, choice }` for a run of `head` on `branch` that tests `tested`. `readSets(places)` and
 * `readRed()` reach outside; the latter answers the files that failed on a red `main` below the tree,
 * or `null` when they cannot stand for its failure, which proves nothing.
 */
export async function makeProofChoice({
  root,
  git,
  branch,
  head,
  tested,
  runtime,
  entries,
  files,
  readSets,
  readRed,
}) {
  const red = readRed();
  const sets = red === null ? [] : await readSets(proofPlaces({ git, branch, head, tested }));
  const compare = originComparisons({ root, git, tree: tested.tree, runtime, entries });
  return { sets, choice: chooseByProofs({ files, sets, failedOnMain: red ?? [], compare }) };
}
