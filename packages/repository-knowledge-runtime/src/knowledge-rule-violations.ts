import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import {
  KnowledgeStoreError,
  readKnowledgeStore,
  recordKnowledgeStoreEvent,
} from "./knowledge-store.js";

/**
 * Records one violation Lervo observed of an owner rule in the knowledge store, the store a
 * `required` raise searches for its evidence (rule lifecycle), never the repository's event store.
 * `evidenceRef` is the check result or review finding ID, or the owner turn's digest; never text.
 */
export function recordKnowledgeRuleViolation(
  storage: KnowledgeStoreStorage,
  violation: {
    ruleId: string;
    source: "check_failed" | "review_finding" | "owner_restated";
    evidenceRef: string;
  },
  now: Date = new Date(),
): string {
  if (readKnowledgeStore(storage).items.get(violation.ruleId)?.kind !== "owner_rule")
    throw new KnowledgeStoreError("knowledge_rule_missing", `No owner rule ${violation.ruleId}.`);
  const observation = {
    projectId: storage.manifest.projectId,
    ruleId: violation.ruleId,
    source: violation.source,
    evidenceRef: violation.evidenceRef,
  };
  // The same check result or finding seen again is the same violation, not another one.
  return recordKnowledgeStoreEvent(
    storage,
    "knowledge.rule.violation_observed",
    { ...observation, occurredAt: now.toISOString() },
    observation,
  );
}
