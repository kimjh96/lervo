// What the record of the base's whole run says of a changed tree, by the comparison of `tools`.
import { resolve } from "node:path";

/** The comparison of `tools` over the record in `base`. */
export async function readRecord(tools, root, base) {
  const load = (name) => import(resolve(tools, "scripts/quality/lib", `${name}.mjs`));
  const { readProofs } = await load("ci-proof-tries");
  const { readProofRecords } = await load("ci-proof-record");
  const { readCiTestLedgers } = await load("ci-test-ledger-runs");
  const { createProofComparison } = await load("ci-proof-comparison");
  const { compareTrees } = await load("ci-proof-trees");
  const { workspaceEntries } = await load("ci-proof-modules");
  const { readVitestAliases } = await load("ci-proof-vite");
  const { workspaceBuilders } = await load("ci-proof-build");
  const functions = await readProofRecords(base);
  const shards = (await readCiTestLedgers(base)).map((ledger) => readProofs(ledger, functions));
  const entries = async () => workspaceEntries(await readVitestAliases(root), root);
  return {
    shards,
    entries: await entries(),
    builders: () => workspaceBuilders(root),
    /** `{ holds, marks, blind }` of one tree; `blind` asks again with the functions of a module gone. */
    judge({ before, after, entries: names, builders, blind }) {
      const trees = compareTrees(root, before, after);
      const marks = {};
      const unseen = [];
      let holds = 0;
      for (const { outputs, proofs } of shards) {
        const comparison = createProofComparison({ trees, outputs, entries: names, builders });
        const ended = (proof) => comparison.endedBy({ ...proof, environmentChanged: null });
        for (const proof of proofs.values()) {
          if (proof.modules === null) marks[proof.file] = ["UNRECORDED"];
          else if (proof.result !== "passed") marks[proof.file] = [`BASE_${proof.result}`];
          else {
            const reasons = ended(proof).map(({ reason }) => reason);
            if (reasons.length > 0) marks[proof.file] = reasons;
            else holds++;
            if (!blind?.tests.includes(proof.file) || !proof.modules.has(blind.file)) continue;
            const none = Array.isArray(proof.modules.get(blind.file)) ? [] : new Set();
            const modules = new Map(proof.modules).set(blind.file, none);
            if (ended({ ...proof, modules }).length === 0) unseen.push(proof.file);
          }
        }
      }
      return { changed: trees.changed, holds, marks, blind: unseen };
    },
  };
}
