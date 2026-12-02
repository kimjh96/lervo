import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { knowledgeAuthority, knowledgeRuleSetDigest } from "@lervo/repository-knowledge";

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
  // Version 0 is the empty store: no owner rules.
  const ruleSetDigest =
    knowledgeAuthority(ledger, storage.manifest.projectId) === "repository"
      ? input.checkoutRuleSetDigest
      : (ledger.versions[input.version - 1]?.ruleSetDigest ?? knowledgeRuleSetDigest([]));
  const payload = {
    sessionDigest: input.sessionDigest,
    agentId: input.agentId,
    version: input.version,
    ruleSetDigest,
    appliedRuleIds: [...new Set(input.appliedRuleIds)].sort(),
    ...(appliedMemoryIds.length === 0 ? {} : { appliedMemoryIds }),
    occurredAt: (input.now ?? new Date()).toISOString(),
  };
  recordKnowledgeStoreEvent(storage, "knowledge.delivery.acknowledged", payload, payload);
  return { version: input.version, ruleSetDigest };
}
