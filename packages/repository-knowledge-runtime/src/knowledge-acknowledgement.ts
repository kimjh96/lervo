import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeAuthority,
  knowledgeRuleSetDigest,
  type KnowledgeStoreLedger,
  ownerKnowledgeKind,
} from "@lervo/repository-knowledge";

import { readKnowledgeStore, recordKnowledgeStoreEvent } from "./knowledge-store.js";
import {
  KnowledgeStoreError,
  requireMemoryWritable,
  requireWritable,
} from "./knowledge-store-writability.js";

/**
 * Records that a session saw a version. The acknowledgement keeps that version's rule-set digest;
 * the gate compares digests, so a later version with the same rule text holds nothing. While the
 * repository holds its rules, the store's versions carry none of them: the acknowledgement keeps
 * the digest of the checkout's rule files, which delivery named, as `checkoutRuleSetDigest`.
 *
 * Every applied rule must be in the rule set the acknowledgement names: the version's owner rules
 * in the store, or the checkout's rules while the repository holds them. Otherwise nothing is
 * recorded, since a rule outside that set would count as applied without having been delivered.
 */
export function acknowledgeKnowledge(
  storage: KnowledgeStoreStorage,
  input: {
    sessionDigest: string;
    agentId: string;
    version: number;
    appliedRuleIds: readonly string[];
    /** The digest of the rules the session's checkout delivers now. */
    checkoutRuleSetDigest: string;
    /** The IDs of the rules the session's checkout delivers now, readable or not. */
    checkoutRuleIds: readonly string[];
    /** Memory entries the agent says it applied (ADR-0693); schema 21 only. */
    appliedMemoryIds?: readonly string[];
    now?: Date;
  },
): { version: number; ruleSetDigest: string } {
  requireWritable(storage);
  const appliedMemoryIds = [...new Set(input.appliedMemoryIds ?? [])].sort();
  if (appliedMemoryIds.length > 0) requireMemoryWritable(storage);
  const ledger = readKnowledgeStore(storage);
  if (!Number.isInteger(input.version) || input.version < 0 || input.version > ledger.version)
    throw new KnowledgeStoreError(
      "knowledge_acknowledgement_invalid",
      `Version ${input.version} does not exist; the store is at version ${ledger.version}.`,
    );
  const repositoryHoldsRules =
    knowledgeAuthority(ledger, storage.manifest.projectId) === "repository";
  // Version 0 is the empty store: no owner rules.
  const ruleSetDigest = repositoryHoldsRules
    ? input.checkoutRuleSetDigest
    : (ledger.versions[input.version - 1]?.ruleSetDigest ?? knowledgeRuleSetDigest([]));
  const appliedRuleIds = [...new Set(input.appliedRuleIds)].sort();
  const checkoutRuleIds = new Set(input.checkoutRuleIds);
  const absent = appliedRuleIds.filter((ruleId) =>
    repositoryHoldsRules
      ? !checkoutRuleIds.has(ruleId)
      : !ownerRuleAt(ledger, ruleId, input.version),
  );
  if (absent.length > 0)
    throw new KnowledgeStoreError(
      "knowledge_acknowledgement_invalid",
      `${absent.join(", ")} ${absent.length === 1 ? "is" : "are"} not in ${
        repositoryHoldsRules ? "the rules this checkout delivers" : `version ${input.version}`
      }; nothing was recorded.`,
    );
  const payload = {
    sessionDigest: input.sessionDigest,
    agentId: input.agentId,
    version: input.version,
    ruleSetDigest,
    appliedRuleIds,
    ...(appliedMemoryIds.length === 0 ? {} : { appliedMemoryIds }),
    occurredAt: (input.now ?? new Date()).toISOString(),
  };
  recordKnowledgeStoreEvent(storage, "knowledge.delivery.acknowledged", payload, payload);
  return { version: input.version, ruleSetDigest };
}

/**
 * Whether `itemId` was an owner rule in the store at `version`. Reads only that item's history and
 * the one version that last changed it, so the cost does not grow with the store's history.
 */
function ownerRuleAt(ledger: KnowledgeStoreLedger, itemId: string, version: number): boolean {
  let last: { version: number; contentHash: string | null } | undefined;
  for (const entry of ledger.history.get(itemId) ?? []) {
    if (entry.version > version) break;
    last = entry;
  }
  if (last === undefined || last.contentHash === null) return false;
  const change = ledger.versions[last.version - 1]?.itemChanges.find(
    (candidate) => candidate.itemId === itemId,
  );
  return change !== undefined && ownerKnowledgeKind(change.kind);
}
