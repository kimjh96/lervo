// Session start's wait labels (ADR-0693 delivery, ADR-0696): whether each open commitment's wait
// happened, as the wait function decides it, with no rules of its own. Session start's selection
// is synchronous, so the subject histories are read first, and the check answers from them.
import type { AgentMemoryEntry, AgentMemoryWait, AnchorState } from "@lervo/repository-knowledge";

import { subjectHistory } from "./agent-commitment-history.js";
import {
  commitmentWaitOutcome,
  type CommitmentWaitOutcome,
  type ObservedReviewComment,
  type ResumedCommitmentRecord,
} from "./agent-commitment-wait.js";
import type { StoredAgentMemory } from "./agent-memory-store.js";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

/** A wait's label at session start: whether its event happened, or why that is unknown. */
export type CommitmentWaitCheck = { readonly happened: boolean } | { readonly unchecked: string };

export interface CommitmentWaitChecksInput {
  readonly storage: KnowledgeStoreStorage;
  /** Every agent's memory, so each subject's history holds the other agents' versions too. */
  readonly all: readonly StoredAgentMemory[];
  /** The same inputs the `Stop` gate passes the wait function. */
  readonly anchorStates: ReadonlyMap<string, AnchorState>;
  readonly resumed: readonly ResumedCommitmentRecord[];
  readonly comments: (wait: AgentMemoryWait) => readonly ObservedReviewComment[] | null;
  /** Agents whose sessions record none of their own forge calls. */
  readonly unrecordedAgents: ReadonlySet<string>;
  readonly now: Date;
}

/** The label of a wait function outcome. */
export function commitmentWaitCheck(outcome: CommitmentWaitOutcome): CommitmentWaitCheck {
  return outcome.outcome === "unchecked"
    ? { unchecked: outcome.reason }
    : { happened: outcome.outcome === "ended" };
}

/**
 * The check session start passes its selection: for each stored commitment that waits, the wait
 * function's outcome as a label. A subject whose history does not read is
 * `handoff_chain_unreadable`; an item not among `all` was not read, `not_checked`.
 */
export async function commitmentWaitChecks(
  input: CommitmentWaitChecksInput,
): Promise<(stored: { itemId: string; entry: AgentMemoryEntry }) => CommitmentWaitCheck> {
  const checks = new Map<string, CommitmentWaitCheck>();
  for (const { itemId, entry } of input.all) {
    const wait = entry.waitsOn ?? null;
    if (entry.kind !== "commitment" || wait === null) continue;
    const history = await subjectHistory(input.storage, entry.subject, input.all).catch(() => null);
    checks.set(
      itemId,
      history === null
        ? { unchecked: "handoff_chain_unreadable" }
        : commitmentWaitCheck(
            commitmentWaitOutcome({
              itemId,
              wait,
              anchorStates: input.anchorStates,
              resumed: input.resumed,
              comments: input.comments(wait),
              history: history.versions,
              historyComplete: history.complete,
              unrecordedAgents: input.unrecordedAgents,
              now: input.now,
            }),
          ),
    );
  }
  return ({ itemId }) => checks.get(itemId) ?? { unchecked: "not_checked" };
}
