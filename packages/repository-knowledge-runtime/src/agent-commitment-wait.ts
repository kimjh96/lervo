import {
  agentMemoryWaitRetired,
  canonicalJson,
  type AgentMemoryWait,
} from "@lervo/repository-knowledge";

import type { StoredAgentMemory } from "./agent-memory-store.js";

/**
 * Whether a commitment's wait ended (ADR-0696, "When a wait ends"): the one place Lervo decides it,
 * for the `Stop` gate and for session start alike. Lervo watches no pull request, check, review, or
 * tag for this (ADR-0699): the only wait that keeps an agent waiting is on a teammate's answer.
 */

/** A teammate's message that reached an agent as a turn, from the room's own records. */
export interface AnswerDelivered {
  readonly fromAgentId: string;
  readonly toAgentId: string;
  readonly deliveredAt: string;
}

export type CommitmentWaitOutcome =
  | { readonly outcome: "ended" }
  | { readonly outcome: "waiting" }
  | { readonly outcome: "unchecked"; readonly reason: string };

export interface CommitmentWaitInput {
  /** The waiting commitment's item, its holder, and its subject. */
  readonly itemId: string;
  readonly agentId: string;
  readonly subject: string;
  readonly wait: AgentMemoryWait;
  /** Messages between agents that were delivered, newest first and bounded. */
  readonly answers: readonly AnswerDelivered[];
  /** Every agent's current memory, so a commitment two agents hold is seen. */
  readonly all: readonly StoredAgentMemory[];
}

/**
 * Two agents hold one commitment when their commitments share the subject and an identical wait,
 * `since` included, which only `hand` copies: its second write failed.
 */
function heldTwice(input: CommitmentWaitInput): boolean {
  const same = canonicalJson(input.wait);
  return input.all.some(
    ({ itemId, entry }) =>
      itemId !== input.itemId &&
      entry.subject === input.subject &&
      entry.agentId !== input.agentId &&
      entry.kind === "commitment" &&
      canonicalJson(entry.waitsOn ?? null) === same,
  );
}

/** Whether a message of the awaited agent reached the holder after the wait began. */
function answeredSince(input: CommitmentWaitInput): boolean {
  const since = Date.parse(input.wait.since);
  return input.answers.some(
    (answer) =>
      answer.fromAgentId === input.wait.fromAgentId &&
      answer.toAgentId === input.agentId &&
      Date.parse(answer.deliveredAt) > since,
  );
}

/**
 * Whether a commitment's wait ended, still waits, or could not be checked:
 *
 * - a retired wait, on an event Lervo no longer watches, keeps no one waiting: it ended;
 * - a wait two agents hold after an unfinished hand-off is unchecked, `handoff_incomplete`;
 * - `room_answered` ends once any message of the awaited agent reached the holder after it began:
 *   an answer, progress, or the notice that its turn was cut off. Looking again costs the holder
 *   one turn; a wait that never ends is the stall.
 */
export function commitmentWaitOutcome(input: CommitmentWaitInput): CommitmentWaitOutcome {
  if (agentMemoryWaitRetired(input.wait)) return { outcome: "ended" };
  if (heldTwice(input)) return { outcome: "unchecked", reason: "handoff_incomplete" };
  return { outcome: answeredSince(input) ? "ended" : "waiting" };
}
