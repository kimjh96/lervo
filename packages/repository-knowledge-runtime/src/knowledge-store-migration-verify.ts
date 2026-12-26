// The verify phase of the knowledge store migration (migration.md "Phases"): the store's own checks
// and the measured ones a baseline adds, recorded on the applied plan.
import {
  checkKnowledgeStoreMigration,
  knowledgeStoreMigrationAppliedVersion,
  knowledgeStoreMigrationMeasuredCheck,
  type KnowledgeStoreMigrationCheck,
  type KnowledgeStoreMigrationVerification,
} from "@lervo/repository-knowledge";

import {
  clock,
  KnowledgeStoreMigrationError,
  requireWritable,
  type KnowledgeStoreMigrationContext,
} from "./knowledge-store-migration-context.js";
import {
  readKnowledgeStoreMigrationPlan,
  recordKnowledgeStoreMigrationPhase,
} from "./knowledge-store-migration-records.js";
import { readKnowledgeStore } from "./knowledge-store.js";

export interface KnowledgeStoreMigrationVerifyResult extends KnowledgeStoreMigrationVerification {
  /** The baseline's measured checks this record does not carry yet; never counted as passed. */
  pendingChecks: string[];
}

/**
 * Records `phase: verified` with the store's own checks and each measured check given. A failed
 * check leaves the authority as it is and is reported; restore is the way back.
 */
export async function verifyKnowledgeStoreMigration(
  context: KnowledgeStoreMigrationContext,
  options: { planId: string; measured?: readonly KnowledgeStoreMigrationCheck[] },
): Promise<KnowledgeStoreMigrationVerifyResult> {
  const { storage } = context;
  requireWritable(storage);
  const ledger = readKnowledgeStore(storage);
  const record = ledger.migrations.get(options.planId);
  if (record === undefined || !record.phases.some((phase) => phase.phase === "applied"))
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_not_applied",
      `Plan ${options.planId} was not applied in this store.`,
    );
  const plan = await readKnowledgeStoreMigrationPlan(storage, record);
  // Compared with the store as this cycle's apply left it: a rule edited or retired since then is
  // ordinary store history, not a failed move.
  const verification = checkKnowledgeStoreMigration(
    plan,
    ledger,
    knowledgeStoreMigrationAppliedVersion(record)!,
  );
  const measured = (options.measured ?? []).filter((check) =>
    knowledgeStoreMigrationMeasuredCheck(check.checkId),
  );
  // Measured results an earlier verify of this cycle recorded stay; a newer result replaces one.
  const earlier = new Map<string, KnowledgeStoreMigrationCheck>();
  const cycleStart = record.phases.findLastIndex((phase) => phase.phase === "applied");
  for (const phase of record.phases.slice(cycleStart))
    for (const check of phase.phase === "verified" ? (phase.checks ?? []) : [])
      if (knowledgeStoreMigrationMeasuredCheck(check.checkId)) earlier.set(check.checkId, check);
  for (const check of measured) earlier.set(check.checkId, check);
  const checks = [...verification.checks, ...earlier.values()];
  recordKnowledgeStoreMigrationPhase(
    storage,
    record,
    { phase: "verified", storeVersion: ledger.version, checks },
    clock(context),
  );
  return {
    ...verification,
    checks,
    pendingChecks: [
      "change_to_delivery",
      "hit_rate_per_turn",
      "same_version_everywhere",
      "hub_or_network_down",
      "freshness_throughput",
      "regression_list",
    ].filter((checkId) => !earlier.has(checkId)),
  };
}
