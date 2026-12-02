// Session start's wait labels (ADR-0693 delivery, ADR-0696): whether each open commitment's wait
// happened, as the wait function decides it, with no rules of its own.
import { agentMemoryWaitRetired, type AgentMemoryEntry } from "@lervo/repository-knowledge";

import {
  commitmentWaitOutcome,
  type AnswerDelivered,
  type CommitmentWaitOutcome,
} from "./agent-commitment-wait.js";
import type { StoredAgentMemory } from "./agent-memory-store.js";

/** A wait's label at session start: whether its event happened, or why that is unknown. */
export type CommitmentWaitCheck = { readonly happened: boolean } | { readonly unchecked: string };

export interface CommitmentWaitChecksInput {
  /** Every agent's memory, so a commitment two agents hold is seen. */
  readonly all: readonly StoredAgentMemory[];
  /** The same deliveries the `Stop` gate passes the wait function. */
  readonly answers: readonly AnswerDelivered[];
}

/** The label of a wait function outcome. */
export function commitmentWaitCheck(outcome: CommitmentWaitOutcome): CommitmentWaitCheck {
  return outcome.outcome === "unchecked"
    ? { unchecked: outcome.reason }
    : { happened: outcome.outcome === "ended" };
}

/**
 * The check session start passes its selection: for each stored commitment that waits, the wait
 * function's outcome as a label. An item not among `all` was not read, `not_checked`.
 */
export function commitmentWaitChecks(
  input: CommitmentWaitChecksInput,
): (stored: { itemId: string; entry: AgentMemoryEntry }) => CommitmentWaitCheck {
  const checks = new Map<string, CommitmentWaitCheck>();
  for (const { itemId, entry } of input.all) {
    const wait = entry.waitsOn ?? null;
    if (entry.kind !== "commitment" || wait === null || agentMemoryWaitRetired(wait)) continue;
    const { agentId, subject } = entry;
    checks.set(
      itemId,
      commitmentWaitCheck(commitmentWaitOutcome({ itemId, agentId, subject, wait, ...input })),
    );
  }
  return ({ itemId }) => checks.get(itemId) ?? { unchecked: "not_checked" };
}
