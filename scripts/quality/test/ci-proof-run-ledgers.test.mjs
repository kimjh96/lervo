import { expect, it } from "vitest";

import { summarizeLedgers } from "../lib/ci-proof-run-ledgers.mjs";

const commit = "a".repeat(40);
const tree = "b".repeat(40);
const ledger = (run) => ({ run: { attempt: 1, revision: commit, ...run }, files: [] });
const treeOf = (run) => summarizeLedgers([ledger(run)]);

it("hands Git only full object names from a ledger (ADR-1183, step 3)", () => {
  expect(treeOf({ tree, parents: [commit] })).toMatchObject({
    revision: commit,
    tree,
    parents: [commit],
  });
  for (const run of [
    { tree, revision: "--upload-pack=x" },
    { tree, parents: [commit, "main"] },
    { tree: "HEAD^{tree}" },
    // A ledger from before the recorder names no tree.
    {},
  ])
    expect(treeOf(run)).toMatchObject({ revision: null, tree: null, parents: [] });
});
