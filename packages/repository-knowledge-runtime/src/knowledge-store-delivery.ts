// What reached a session from the knowledge store (ADR-0687 delivery, ADR-0693 memory): delivery
// and observed injection records. The acknowledgement is `knowledge-acknowledgement.ts`.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import type { KnowledgeCallKind, KnowledgeRuleForm } from "@lervo/schemas";

import { appendKnowledgeStoreEvent } from "./knowledge-store.js";
import { draft } from "./knowledge-store-events.js";
import {
  DELIVERY_CONTEXT_EVENT_SCHEMA_VERSION,
  deliveryContextWritable,
  LAUNCH_DELIVERY_EVENT_SCHEMA_VERSION,
  launchDeliveryWritable,
  MEMORY_DELIVERY_MEASURE_EVENT_SCHEMA_VERSION,
  memoryDeliveryMeasureWritable,
  requireMemoryWritable,
  requireWritable,
  RULE_DELIVERY_FORM_EVENT_SCHEMA_VERSION,
  ruleDeliveryFormWritable,
} from "./knowledge-store-writability.js";

/** One delivery to an agent session, as `knowledge.delivery.recorded` keeps it (delivery). */
export interface KnowledgeDeliveryRecord {
  sessionDigest: string;
  /** The Lervo agent the session runs as; `null` for a session no agent identity names. */
  agentId: string | null;
  /** The adapter whose hook delivered, such as `claude`. */
  adapter: string;
  turnDigest: string;
  version: number;
  /**
   * `launch`: rules a hosted launch put in the session's system prompt (ADR-0728). A writer below
   * schema 23 records them as `session_start`.
   */
  trigger: "session_start" | "prompt" | "tool_call" | "gate" | "recall" | "launch";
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
  /** Characters of the memory block the delivery gave (ADR-0726); schema 24 only. */
  memoryCharacters?: number;
  /**
   * Time spent reading and choosing agent memory in the hook since its previous recorded delivery
   * (ADR-0726), in whole microseconds; schema 24 only.
   */
  memorySelection?: KnowledgeMemorySelectionTime;
  /**
   * Every rule the answer carried with its form, the rules for every reply included (ADR-0853);
   * schema 31 only. One answer may carry a rule twice, whole and by title.
   */
  ruleForms?: readonly { ruleId: string; form: KnowledgeRuleForm }[];
  /** What the calls the answer was for do, each kind once (ADR-0853); schema 31 only. */
  callKinds?: readonly KnowledgeCallKind[];
  /** When the session's context was last emptied, if known (ADR-0853); schema 31 only. */
  contextStartedAt?: string;
  /**
   * Whose context of the session the answer went to: the digest of the subagent's ID, or `null` for
   * the session's own (ADR-1021); schema 34 only. Absent when the caller cannot tell. Below 34 a
   * subagent's delivery goes without its `contextStartedAt` too, which would read as the session's.
   */
  subagentDigest?: string | null;
}

/** Wall and CPU time of one memory selection; CPU counts this process only, not Git children. */
export interface KnowledgeMemorySelectionTime {
  wallMicroseconds: number;
  cpuMicroseconds: number;
}

/**
 * Records what one delivery selected, loaded, and omitted. A delivery that chose nothing is
 * recorded only where it starts a context (ADR-0853); a turn without a record has an unknown delivery, never a delivered one. Memory fields
 * are schema 21's, so a delivery that carries memory needs a writer at 21. Memory measures are
 * schema 24's, rule forms, call kinds, and the context start 31's, and the subagent 34's: below it
 * they are left out, and the rest of the delivery is still recorded.
 */
export function recordKnowledgeDelivery(
  storage: KnowledgeStoreStorage,
  delivery: KnowledgeDeliveryRecord,
  now: Date = new Date(),
): string {
  requireWritable(storage);
  const {
    memory,
    memoryCharacters,
    memorySelection,
    ruleForms,
    callKinds,
    contextStartedAt: startedAt,
    subagentDigest,
    ...rules
  } = delivery;
  if (memory !== undefined || delivery.trigger === "recall") requireMemoryWritable(storage);
  // ADR-0728: a launch delivery is schema 23's; below it the record keeps `session_start`, and
  // every other delivery keeps the store's own version.
  const launched = rules.trigger === "launch" && launchDeliveryWritable(storage);
  const trigger = rules.trigger === "launch" && !launched ? "session_start" : rules.trigger;
  // ADR-0726: a delivery's memory measures are schema 24's; below it the delivery goes without.
  const measured =
    (memoryCharacters !== undefined || memorySelection !== undefined) &&
    memoryDeliveryMeasureWritable(storage);
  // ADR-1021: the subagent is schema 34's; below it the delivery goes without, and a subagent's
  // start with it, since a reader would take that for the start of the session's own context.
  const placed = subagentDigest !== undefined && deliveryContextWritable(storage);
  const contextStartedAt = placed || !subagentDigest ? startedAt : undefined;
  // ADR-0853: the forms, call kinds, and context start are schema 31's; below it the delivery
  // goes without.
  const formed =
    (ruleForms !== undefined || callKinds !== undefined || contextStartedAt !== undefined) &&
    ruleDeliveryFormWritable(storage);
  const payload = {
    ...rules,
    trigger,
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
    ...(measured && memoryCharacters !== undefined ? { memoryCharacters } : {}),
    ...(measured && memorySelection !== undefined
      ? {
          memorySelection: {
            wallMicroseconds: memorySelection.wallMicroseconds,
            cpuMicroseconds: memorySelection.cpuMicroseconds,
          },
        }
      : {}),
    ...(formed && ruleForms !== undefined
      ? { ruleForms: ruleForms.map(({ ruleId, form }) => ({ ruleId, form })) }
      : {}),
    ...(formed && callKinds !== undefined ? { callKinds: [...callKinds] } : {}),
    ...(formed && contextStartedAt !== undefined ? { contextStartedAt } : {}),
    ...(placed ? { subagentDigest } : {}),
    occurredAt: now.toISOString(),
  };
  const version = placed
    ? DELIVERY_CONTEXT_EVENT_SCHEMA_VERSION
    : formed
      ? RULE_DELIVERY_FORM_EVENT_SCHEMA_VERSION
      : measured
        ? MEMORY_DELIVERY_MEASURE_EVENT_SCHEMA_VERSION
        : launched
          ? LAUNCH_DELIVERY_EVENT_SCHEMA_VERSION
          : undefined;
  return version === undefined
    ? appendKnowledgeStoreEvent(storage, "knowledge.delivery.recorded", payload)
    : appendKnowledgeStoreEvent(
        storage,
        "knowledge.delivery.recorded",
        payload,
        undefined,
        version,
      );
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
 * `delivery` names the one delivery observed, so a repeat of it records nothing, while another
 * delivery of the same rules by the same answer has a record of its own (ADR-0900). Returns whether
 * this call recorded it.
 */
export function recordKnowledgeDeliveryObservation(
  storage: KnowledgeStoreStorage,
  observation: KnowledgeDeliveryObservation,
  now: Date = new Date(),
  delivery?: string,
): boolean {
  requireWritable(storage);
  const { observedMemoryIds = [], unknownMemoryIds = [], ...rules } = observation;
  const memory = observedMemoryIds.length + unknownMemoryIds.length > 0;
  if (memory) requireMemoryWritable(storage);
  const payload = {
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
  };
  const event = draft(
    storage,
    "knowledge.delivery.observed",
    payload,
    delivery === undefined ? payload : { delivery },
  );
  if (storage.events.get(event.eventId)) return false;
  storage.events.append(event);
  return true;
}
