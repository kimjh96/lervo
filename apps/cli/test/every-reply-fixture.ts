// A checkout whose owner rules live in the Lervo store, with chosen ones placed in `every_reply`.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { withPolicyKnowledgeAuthority } from "@lervo/repository-knowledge";
import {
  applyKnowledgeStoreMigration,
  planKnowledgeStoreMigration,
  readKnowledgeStore,
  recordKnowledgeRuleScopes,
} from "@lervo/repository-knowledge-runtime";

import { FakeForge, git, rulePath, storeRepository } from "./knowledge-store-fixture.js";

/** A checkout whose one rule moved to the store; each rule of `placed` is for every reply. */
export async function everyReplyCheckout(
  roots: string[],
  placed: readonly string[],
): Promise<string> {
  const root = await storeRepository(roots);
  const storage = await openKnowledgeStoreStorage(root);
  try {
    const context = {
      repositoryRoot: root,
      evidenceRoot: root,
      storage,
      forge: new FakeForge(),
      restoreReady: true,
      proposalOfferingReady: true,
    };
    const { plan } = await planKnowledgeStoreMigration(context, { record: true });
    await applyKnowledgeStoreMigration(context, { planId: plan.planId });
    const { items } = readKnowledgeStore(storage);
    if (placed.length > 0)
      await recordKnowledgeRuleScopes(
        storage,
        placed.map((ruleId) => ({
          ruleId,
          scope: { paths: [], roles: [], phases: [], actions: [] },
          documents: [],
          derivation: {
            basedOn: items.get(ruleId)!.contentHash,
            outcome: "derived",
            reachScheme: 2,
            reach: "every_reply",
            reasonIds: [],
            grounds: [],
            evidenceRefs: ["sha256:proposal", "sha256:check"],
            by: "lervo",
            decidedAt: "2026-12-06T00:00:00.000Z",
          },
        })),
        new Date("2026-12-06T00:00:00.000Z"),
      );
  } finally {
    await storage.close();
  }
  const policy = join(root, ".lervo/knowledge/policy.yaml");
  await writeFile(policy, withPolicyKnowledgeAuthority(await readFile(policy, "utf8"), "store"));
  git(root, "rm", "--quiet", rulePath);
  git(root, "commit", "--quiet", "-am", "chore: move Lervo knowledge to the Lervo store");
  return root;
}
