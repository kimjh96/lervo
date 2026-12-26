// The rollout conditions a knowledge store migration waits for (rollout.md, migration.md
// "Apply"). Each is a reviewed constant that the pull request making it true turns on, so a release
// never carries an apply whose preconditions are still open. Apply and the `lervo upgrade` stage
// both ask here, in the same order, and refuse with the first condition still open.
import { writerEventSchemaVersion } from "@lervo/event-contract";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

/**
 * Canonicalization and normalization store their results as proposals and read their pending
 * documents from the store (plan item `pli_cd614736`). Without it a repository at `store`
 * authority would stop all convergence with no end date.
 */
export const KNOWLEDGE_STORE_CONVERGENCE_PROPOSALS_STORED = true;

/**
 * Restore carries back what the store gained after apply, writes only what the base tree held, and
 * resumes after an interruption (plan items `pli_55497a33`, `pli_e8734011`, and `pli_8017f5db`).
 * Without it a restore could lose rules or lifecycle state, so apply would wait.
 */
export const KNOWLEDGE_STORE_RESTORE_READY = true;

/**
 * Lervo offers stored proposals at the commit gate and Stop and records their outcomes (plan item
 * `pli_17d6f7f9`). Without it, proposals would only pile up under store authority and every
 * document update would stop with no end date; the CLI's proposal gate now offers them.
 */
export const KNOWLEDGE_STORE_PROPOSAL_OFFERING_READY = true;

/** The event schema convergence results need: `knowledge_path` items and `canonicalization` proposals. */
export const KNOWLEDGE_STORE_MIGRATION_WRITER_SCHEMA = 21;

export type KnowledgeStoreMigrationGateCode =
  | "knowledge_store_convergence_pending"
  | "knowledge_store_restore_pending"
  | "knowledge_store_proposal_offering_pending"
  | "knowledge_store_writer_pending";

export interface KnowledgeStoreMigrationGateOverrides {
  /** Tests stand in for the rollout constants; the CLI never sets them. */
  convergenceProposalsStored?: boolean;
  restoreReady?: boolean;
  proposalOfferingReady?: boolean;
}

/** The first open rollout condition, or `null` when apply may run. */
export function knowledgeStoreMigrationGate(
  storage: Pick<KnowledgeStoreStorage, "writableEventSchemaVersion">,
  overrides: KnowledgeStoreMigrationGateOverrides = {},
): { code: KnowledgeStoreMigrationGateCode; message: string } | null {
  if (!(overrides.convergenceProposalsStored ?? KNOWLEDGE_STORE_CONVERGENCE_PROPOSALS_STORED))
    return {
      code: "knowledge_store_convergence_pending",
      message:
        "Canonicalization and normalization do not store their results as proposals yet (pli_cd614736); a repository at store authority would stop all convergence, so the migration waits for that release.",
    };
  if (!(overrides.restoreReady ?? KNOWLEDGE_STORE_RESTORE_READY))
    return {
      code: "knowledge_store_restore_pending",
      message:
        "Restore does not yet carry back rules, lifecycle state, and skills the store gained after apply (pli_55497a33, pli_e8734011, pli_8017f5db); the migration waits for the release that has them.",
    };
  if (!(overrides.proposalOfferingReady ?? KNOWLEDGE_STORE_PROPOSAL_OFFERING_READY))
    return {
      code: "knowledge_store_proposal_offering_pending",
      message:
        "Lervo does not yet offer stored document proposals at the commit gate (pli_17d6f7f9); under store authority they would only pile up, so the migration waits for the release that offers them.",
    };
  const writer = writerEventSchemaVersion(storage.writableEventSchemaVersion);
  if (writer < KNOWLEDGE_STORE_MIGRATION_WRITER_SCHEMA)
    return {
      code: "knowledge_store_writer_pending",
      message: `Convergence stores its results with event schema ${KNOWLEDGE_STORE_MIGRATION_WRITER_SCHEMA}, and this checkout writes schema ${writer}; run \`lervo upgrade --apply\` first.`,
    };
  return null;
}
