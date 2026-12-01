// What every step of the knowledge store migration shares: where it runs, its failures, and how
// its phase records name a plan.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import type {
  KnowledgeStoreMigrationBlocker,
  KnowledgeStoreMigrationPlan,
} from "@lervo/repository-knowledge";

import type { KnowledgeStoreMigrationForge } from "./knowledge-store-migration-forge.js";
import { knowledgeStoreWritable } from "./knowledge-store.js";

export type KnowledgeStoreMigrationErrorCode =
  | "knowledge_store_inactive"
  | "knowledge_store_convergence_pending"
  | "knowledge_store_migration_blocked"
  | "knowledge_store_migration_plan_stale"
  | "knowledge_store_migration_plan_unknown"
  | "knowledge_store_migration_other_plan_applied"
  | "knowledge_store_migration_not_applied"
  /** The store kept changing while restore compared it with the repository; nothing recorded. */
  | "knowledge_store_migration_restore_raced";

export class KnowledgeStoreMigrationError extends Error {
  constructor(
    readonly code: KnowledgeStoreMigrationErrorCode,
    message: string,
    readonly blockers: readonly KnowledgeStoreMigrationBlocker[] = [],
  ) {
    super(message);
    this.name = "KnowledgeStoreMigrationError";
  }
}

export interface KnowledgeStoreMigrationContext {
  repositoryRoot: string;
  evidenceRoot: string;
  storage: KnowledgeStoreStorage;
  forge: KnowledgeStoreMigrationForge;
  remote?: string;
  baseBranch?: string;
  now?: () => Date;
  /** Tests stand in for the rollout gate; the CLI never sets it. */
  convergenceProposalsStored?: boolean;
}

export const clock = (context: KnowledgeStoreMigrationContext) =>
  (context.now ?? (() => new Date()))();
export const remoteOf = (context: KnowledgeStoreMigrationContext) => context.remote ?? "origin";

export function requireWritable(storage: KnowledgeStoreStorage): void {
  if (!knowledgeStoreWritable(storage))
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_inactive",
      "The knowledge store writes event schema 20, which this checkout has not activated; run `lervo upgrade --apply` first.",
    );
}

export function recordOf(plan: KnowledgeStoreMigrationPlan, planDigest: string) {
  return {
    planId: plan.planId,
    repositoryId: plan.repositoryId,
    itemCount: plan.items.length,
    planDigest,
  };
}
