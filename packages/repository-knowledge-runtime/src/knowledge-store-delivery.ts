// What reached a session from the knowledge store, and what the session says it applied
// (ADR-0687 delivery, ADR-0693 memory): delivery, observed injection, and acknowledgement records.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { knowledgeRuleSetDigest } from "@lervo/repository-knowledge";

import { appendKnowledgeStoreEvent, readKnowledgeStore } from "./knowledge-store.js";
import {
  KnowledgeStoreError,
  requireMemoryWritable,
  requireWritable,
} from "./knowledge-store-writability.js";

/**
 * Records that a session saw a version. The acknowledgement keeps that version's rule-set digest;
 * the gate compares digests, so a later version with the same rule text holds nothing.
 */
export function acknowledgeKnowledge(
  storage: KnowledgeStoreStorage,
  input: {
    sessionDigest: string;
    agentId: string;
    version: number;
    appliedRuleIds: readonly string[];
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
  const version = ledger.versions[input.version - 1] ?? {
    ruleSetDigest: knowledgeRuleSetDigest([]),
  };
  appendKnowledgeStoreEvent(storage, "knowledge.delivery.acknowledged", {
    sessionDigest: input.sessionDigest,
    agentId: input.agentId,
    version: input.version,
    ruleSetDigest: version.ruleSetDigest,
    appliedRuleIds: [...new Set(input.appliedRuleIds)].sort(),
    ...(appliedMemoryIds.length === 0 ? {} : { appliedMemoryIds }),
    occurredAt: (input.now ?? new Date()).toISOString(),
  });
  return { version: input.version, ruleSetDigest: version.ruleSetDigest };
}

/** One delivery to an agent session, as `knowledge.delivery.recorded` keeps it (delivery). */
export interface KnowledgeDeliveryRecord {
  sessionDigest: string;
  /** The Lervo agent the session runs as; `null` for a session no agent identity names. */
  agentId: string | null;
  /** The adapter whose hook delivered, such as `claude`. */
  adapter: string;
  turnDigest: string;
  version: number;
  trigger: "session_start" | "prompt" | "tool_call" | "gate" | "recall";
  /** Whether the call was refused with the rules as its reason. */
  decision: "context" | "deny";
  selectedRuleIds: readonly string[];
  loadedRuleIds: readonly string[];
  omittedRules: readonly { itemId: string; reason: "character_limit" | "not_applicable" }[];
  outputCharacters: number;
  /** Agent memory the delivery chose, gave, and left out (ADR-0693); schema 21 only. */
  memory?: {
    selectedMemoryIds: readonly string[];
    loadedMemory: readonly {
      itemId: string;
      form: "subject" | "text";
      anchors: "none" | "current" | "stale" | "unknown";
    }[];
    omittedMemory: readonly {
      itemId: string;
      reason: "character_limit" | "not_applicable" | "against_canon";
    }[];
  };
}

/**
 * Records what one delivery selected, loaded, and omitted. A delivery that chose nothing is not
 * recorded; a turn without a record has an unknown delivery, never a delivered one. Memory fields
 * are schema 21's, so a delivery that carries memory needs a writer at 21.
 */
export function recordKnowledgeDelivery(
  storage: KnowledgeStoreStorage,
  delivery: KnowledgeDeliveryRecord,
  now: Date = new Date(),
): string {
  requireWritable(storage);
  const { memory, ...rules } = delivery;
  if (memory !== undefined || delivery.trigger === "recall") requireMemoryWritable(storage);
  return appendKnowledgeStoreEvent(storage, "knowledge.delivery.recorded", {
    ...rules,
    selectedRuleIds: [...new Set(delivery.selectedRuleIds)],
    loadedRuleIds: [...new Set(delivery.loadedRuleIds)],
    omittedRules: delivery.omittedRules.map((rule) => ({ ...rule })),
    ...(memory === undefined
      ? {}
      : {
          selectedMemoryIds: [...new Set(memory.selectedMemoryIds)],
          loadedMemory: memory.loadedMemory.map((item) => ({ ...item })),
          omittedMemory: memory.omittedMemory.map((item) => ({ ...item })),
        }),
    occurredAt: now.toISOString(),
  });
}

/** What the provider's transcript showed of one delivery (delivery, "Observing injection and use"). */
export interface KnowledgeDeliveryObservation {
  sessionDigest: string;
  turnDigest: string;
  version: number;
  /** Loaded rules whose delivered text the transcript shows the model received whole. */
  observedRuleIds: readonly string[];
  /** Loaded rules the transcript does not show, or whose text changed since. */
  unknownRuleIds: readonly string[];
  /** The same for loaded memory entries (ADR-0693); schema 21 only. */
  observedMemoryIds?: readonly string[];
  unknownMemoryIds?: readonly string[];
}

/**
 * Records `knowledge.delivery.observed` from adapter evidence only: the delivered text in the
 * provider's own transcript as context the model received. Absence means injection is unknown.
 */
export function recordKnowledgeDeliveryObservation(
  storage: KnowledgeStoreStorage,
  observation: KnowledgeDeliveryObservation,
  now: Date = new Date(),
): string {
  requireWritable(storage);
  const { observedMemoryIds = [], unknownMemoryIds = [], ...rules } = observation;
  const memory = observedMemoryIds.length + unknownMemoryIds.length > 0;
  if (memory) requireMemoryWritable(storage);
  return appendKnowledgeStoreEvent(storage, "knowledge.delivery.observed", {
    ...rules,
    observedRuleIds: [...new Set(observation.observedRuleIds)].sort(),
    unknownRuleIds: [...new Set(observation.unknownRuleIds)].sort(),
    ...(memory
      ? {
          observedMemoryIds: [...new Set(observedMemoryIds)].sort(),
          unknownMemoryIds: [...new Set(unknownMemoryIds)].sort(),
        }
      : {}),
    evidence: "provider_transcript_match",
    occurredAt: now.toISOString(),
  });
}
