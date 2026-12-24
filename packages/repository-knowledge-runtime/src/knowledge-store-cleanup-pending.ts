// Whether a repository still holds the files its knowledge store move took (ADR-0933). The move
// changes only this host's store; the cleanup that removes the files is a separate, deliberate step.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeStoreMigrationCycle,
  loadRepositoryKnowledgeAuthority,
  policyTextKnowledgeAuthority,
} from "@lervo/repository-knowledge";

import { baseBranchRef } from "./checkout-base-branch.js";
import {
  knowledgeLocalCleanupTag,
  knowledgeLocalEffectCommit,
} from "./knowledge-store-migration-cleanup-local.js";
import { knowledgeCleanupBranch } from "./knowledge-store-migration-cleanup-pull.js";
import type { KnowledgeStoreMigrationContext } from "./knowledge-store-migration-context.js";
import { readBlobs, treeEntries } from "./knowledge-store-migration-git.js";
import { readKnowledgeStoreMigrationPlan } from "./knowledge-store-migration-records.js";
import { readKnowledgeStore } from "./knowledge-store.js";

const POLICY = ".lervo/knowledge/policy.yaml";

async function policyAuthorityAt(root: string, revision: string): Promise<string> {
  const [entry] = await treeEntries(root, revision, [POLICY]);
  if (entry === undefined) return "repository";
  const text = (await readBlobs(root, [entry.blob])).get(entry.blob)!.toString("utf8");
  return policyTextKnowledgeAuthority(text);
}

/**
 * Whether this host's store holds the authority and no cleanup reached the repository yet. Every
 * cleanup writes `knowledge.authority: store` with its removals, so a policy that says so, in the
 * checkout or on the base branch, is a cleanup done. A local plan's cleanup commit counts too,
 * also when a later commit changed the policy.
 */
export async function knowledgeCleanupPending(
  storage: KnowledgeStoreStorage,
  root: string,
): Promise<boolean> {
  const ledger = readKnowledgeStore(storage);
  const planId = ledger.appliedPlans.get(storage.manifest.projectId);
  const record = planId === undefined ? undefined : ledger.migrations.get(planId);
  if (record === undefined) return false;
  if ((await loadRepositoryKnowledgeAuthority(root)) === "store") return false;
  const plan = await readKnowledgeStoreMigrationPlan(storage, record);
  const base = await baseBranchRef(root, plan.baseBranch);
  if (base !== null && (await policyAuthorityAt(root, base.ref)) === "store") return false;
  if (plan.baseSource !== "local") return true;
  const tag = knowledgeLocalCleanupTag(plan.planId, knowledgeStoreMigrationCycle(record));
  for (const revision of ["HEAD", `refs/heads/${plan.baseBranch}`])
    if ((await knowledgeLocalEffectCommit(root, "knowledge_store_cleanup", tag, revision)) !== null)
      return false;
  return true;
}

/**
 * Whether the cleanup already waits in a pull request, so asking for it again has nothing to do. A
 * merged one counts: the checkout has not fetched it yet. A closed one does not.
 */
export async function knowledgeCleanupProposed(
  context: Pick<KnowledgeStoreMigrationContext, "forge" | "storage">,
): Promise<boolean> {
  const { storage, forge } = context;
  const ledger = readKnowledgeStore(storage);
  const planId = ledger.appliedPlans.get(storage.manifest.projectId);
  const record = planId === undefined ? undefined : ledger.migrations.get(planId);
  if (planId === undefined || record === undefined) return false;
  if ((await readKnowledgeStoreMigrationPlan(storage, record)).baseSource === "local") return false;
  const pull = await forge.pullRequest(
    knowledgeCleanupBranch(planId, knowledgeStoreMigrationCycle(record)),
  );
  return pull !== null && pull.state !== "closed";
}
