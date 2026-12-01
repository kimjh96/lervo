// Reads over a repository's applied migration plan (migration.md "Repository checks"): the alias
// table from each moved file's former path to its item, and the moved lifecycle baseline. Old
// events and epochs name rules by path; readers resolve them here. Each item's imported Git
// history stays in the plan document beside the aliases.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  KNOWLEDGE_LIFECYCLE_BASELINE_ITEM_ID,
  knowledgeStoreMigrationAliases,
  type KnowledgeStoreMigrationPlan,
} from "@lervo/repository-knowledge";

import { readKnowledgeStoreMigrationPlan } from "./knowledge-store-migration-records.js";
import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";

/** The plan this repository's `store` authority came from, or `null` before apply. */
async function readAppliedKnowledgeStoreMigrationPlan(
  storage: KnowledgeStoreStorage,
): Promise<KnowledgeStoreMigrationPlan | null> {
  const ledger = readKnowledgeStore(storage);
  const planId = ledger.appliedPlans.get(storage.manifest.projectId);
  if (planId === undefined) return null;
  return readKnowledgeStoreMigrationPlan(storage, ledger.migrations.get(planId)!);
}

/** The alias table: each former repository path to the item it became. Empty before apply. */
export async function readKnowledgeAliases(
  storage: KnowledgeStoreStorage,
): Promise<Map<string, string>> {
  const plan = await readAppliedKnowledgeStoreMigrationPlan(storage);
  return plan === null ? new Map() : knowledgeStoreMigrationAliases(plan);
}

/**
 * The owner-accepted lifecycle baseline the store keeps once the repository moved, or `null`
 * when the repository still holds it or none was ever accepted.
 */
export async function readStoredLifecycleBaseline(
  storage: KnowledgeStoreStorage,
): Promise<Uint8Array | null> {
  const ledger = readKnowledgeStore(storage);
  const item = ledger.items.get(KNOWLEDGE_LIFECYCLE_BASELINE_ITEM_ID);
  return item === undefined ? null : readKnowledgeContent(storage, item.contentHash);
}
