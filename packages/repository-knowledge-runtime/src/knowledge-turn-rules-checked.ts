// At each turn's end, the owner rules whose scope selects a path the turn wrote, split by whether
// the session held each one in full when it wrote (pli_c15a8772, delivery, "Rules a turn's writes
// were checked against"). Only rule IDs, counts, and digests; never a path or rule text.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import { appendKnowledgeStoreEvent } from "./knowledge-store.js";
import {
  KnowledgeStoreError,
  TURN_RULES_CHECKED_EVENT_SCHEMA_VERSION,
  turnRulesCheckedWritable,
} from "./knowledge-store-writability.js";

/** Why the session did not hold a rule in full when a write its scope selects ran. */
export type KnowledgeTurnRuleMissing = "not_received" | "older_text" | "title_only";

/** One ended turn, as `knowledge.turn.rules_checked` keeps it. */
export interface KnowledgeTurnRulesChecked {
  sessionDigest: string;
  agentId: string | null;
  adapter: string;
  turnDigest: string;
  endedBy: "stop" | "next_prompt" | "abandoned";
  version: number;
  writtenPaths: number;
  uncheckedWrites: number;
  heldRuleIds: readonly string[];
  missingRules: readonly { itemId: string; reason: KnowledgeTurnRuleMissing }[];
  uncountedRules: number;
}

/**
 * Records one ended turn once: its ID comes from the session and the turn, so recording the same
 * turn again adds nothing. Refused below writer schema 23, which no earlier reader reads.
 */
export function recordKnowledgeTurnRulesChecked(
  storage: KnowledgeStoreStorage,
  turn: KnowledgeTurnRulesChecked,
  now: Date = new Date(),
): string {
  if (!turnRulesCheckedWritable(storage))
    throw new KnowledgeStoreError(
      "knowledge_store_inactive",
      `A turn's rule check writes event schema ${TURN_RULES_CHECKED_EVENT_SCHEMA_VERSION}, which this repository activates once every reader supports it.`,
    );
  return appendKnowledgeStoreEvent(
    storage,
    "knowledge.turn.rules_checked",
    {
      ...turn,
      heldRuleIds: [...new Set(turn.heldRuleIds)].sort(),
      missingRules: [...turn.missingRules]
        .sort((left, right) => (left.itemId < right.itemId ? -1 : 1))
        .map((rule) => ({ ...rule })),
      occurredAt: now.toISOString(),
    },
    { sessionDigest: turn.sessionDigest, turnDigest: turn.turnDigest },
    TURN_RULES_CHECKED_EVENT_SCHEMA_VERSION,
  );
}
