// The verify phase's own checks (migration.md "Verify"): what the store holds against what the
// plan moved. The six checks of the baseline measure agents over days; they are recorded from their
// measured results, never assumed, so an unmeasured check stays pending instead of passing.
import {
  knowledgeStoreMigrationAliases,
  type KnowledgeStoreMigrationPlan,
} from "./knowledge-store-migration-plan.js";
import type { KnowledgeStoreLedger } from "./knowledge-store-ledger.js";

export type KnowledgeStoreMigrationCheckResult = "passed" | "failed";

export interface KnowledgeStoreMigrationCheck {
  checkId: string;
  result: KnowledgeStoreMigrationCheckResult;
}

/** The baseline's six checks (knowledge-store-baseline.md "Verification"), in its order. */
export const KNOWLEDGE_STORE_MIGRATION_MEASURED_CHECKS = [
  "change_to_delivery",
  "hit_rate_per_turn",
  "same_version_everywhere",
  "hub_or_network_down",
  "freshness_throughput",
  "regression_list",
] as const;

export type KnowledgeStoreMigrationMeasuredCheck =
  (typeof KNOWLEDGE_STORE_MIGRATION_MEASURED_CHECKS)[number];

export function knowledgeStoreMigrationMeasuredCheck(
  value: string,
): value is KnowledgeStoreMigrationMeasuredCheck {
  return (KNOWLEDGE_STORE_MIGRATION_MEASURED_CHECKS as readonly string[]).includes(value);
}

export interface KnowledgeStoreMigrationVerification {
  checks: KnowledgeStoreMigrationCheck[];
  /** Items whose store bytes are missing or differ from the plan's, by item ID. */
  mismatchedItemIds: string[];
  /** Inbound links whose target no alias resolves to a stored item. */
  unresolvedLinks: { document: string; target: string }[];
}

/**
 * Compares the store with an applied plan: every planned item's stored hash equals its source
 * hash (`store_bytes`), the store holds as many of the plan's items as it planned (`item_count`),
 * and every inbound link resolves through the alias table to a stored item (`inbound_links`).
 */
export function checkKnowledgeStoreMigration(
  plan: Pick<KnowledgeStoreMigrationPlan, "items" | "inboundLinks">,
  ledger: Pick<KnowledgeStoreLedger, "items">,
): KnowledgeStoreMigrationVerification {
  const mismatchedItemIds = plan.items
    .filter((item) => ledger.items.get(item.itemId)?.contentHash !== item.contentHash)
    .map((item) => item.itemId);
  const stored = new Set(
    plan.items.filter((item) => ledger.items.has(item.itemId)).map((item) => item.itemId),
  );
  const planned = new Set(plan.items.map((item) => item.itemId));
  const aliases = knowledgeStoreMigrationAliases(plan);
  const unresolvedLinks = plan.inboundLinks
    .filter((link) => {
      const itemId = aliases.get(link.targetPath);
      return itemId === undefined || !ledger.items.has(itemId);
    })
    .map((link) => ({ document: link.document, target: link.target }));
  const result = (passed: boolean): KnowledgeStoreMigrationCheckResult =>
    passed ? "passed" : "failed";
  return {
    checks: [
      { checkId: "store_bytes", result: result(mismatchedItemIds.length === 0) },
      { checkId: "item_count", result: result(stored.size === planned.size) },
      { checkId: "inbound_links", result: result(unresolvedLinks.length === 0) },
    ],
    mismatchedItemIds,
    unresolvedLinks,
  };
}
