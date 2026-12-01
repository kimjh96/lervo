// The verify phase's own checks (migration.md "Verify"): what the store holds against what the
// plan moved. The six checks of the baseline measure agents over days; they are recorded from their
// measured results, never assumed, so an unmeasured check stays pending instead of passing.
import {
  knowledgeStoreMigrationAliases,
  type KnowledgeStoreMigrationPlan,
} from "./knowledge-store-migration-plan.js";
import { knowledgeItemHashAt, type KnowledgeStoreLedger } from "./knowledge-store-ledger.js";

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
 * Compares the store with an applied plan. `store_authority`: the repository's store authority
 * came from this plan; without it, readers still read the repository and the cleanup would delete
 * what they read. The rest compares the store as the apply left it, at `appliedVersion`, so a rule
 * edited or retired since then fails nothing: `store_bytes` (every planned item's hash equals its
 * source hash), `item_count` (the store held as many of the plan's items as it planned), and
 * `inbound_links` (every inbound link resolves through the alias table to a stored item).
 */
export function checkKnowledgeStoreMigration(
  plan: Pick<KnowledgeStoreMigrationPlan, "planId" | "repositoryId" | "items" | "inboundLinks">,
  ledger: Pick<KnowledgeStoreLedger, "history" | "appliedPlans">,
  appliedVersion: number,
): KnowledgeStoreMigrationVerification {
  const hashAt = (itemId: string) => knowledgeItemHashAt(ledger, itemId, appliedVersion);
  const mismatchedItemIds = plan.items
    .filter((item) => hashAt(item.itemId) !== item.contentHash)
    .map((item) => item.itemId);
  const stored = new Set(
    plan.items.filter((item) => hashAt(item.itemId) !== null).map((item) => item.itemId),
  );
  const planned = new Set(plan.items.map((item) => item.itemId));
  const aliases = knowledgeStoreMigrationAliases(plan);
  const unresolvedLinks = plan.inboundLinks
    .filter((link) => {
      const itemId = aliases.get(link.targetPath);
      return itemId === undefined || hashAt(itemId) === null;
    })
    .map((link) => ({ document: link.document, target: link.target }));
  const result = (passed: boolean): KnowledgeStoreMigrationCheckResult =>
    passed ? "passed" : "failed";
  return {
    checks: [
      {
        checkId: "store_authority",
        result: result(ledger.appliedPlans.get(plan.repositoryId) === plan.planId),
      },
      { checkId: "store_bytes", result: result(mismatchedItemIds.length === 0) },
      { checkId: "item_count", result: result(stored.size === planned.size) },
      { checkId: "inbound_links", result: result(unresolvedLinks.length === 0) },
    ],
    mismatchedItemIds,
    unresolvedLinks,
  };
}
