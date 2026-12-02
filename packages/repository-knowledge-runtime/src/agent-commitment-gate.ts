import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  ANCHOR_LIMIT,
  agentMemoryCommitmentState,
  anchorKey,
  type AgentMemoryWait,
  type Anchor,
  type AnchorState,
} from "@lervo/repository-knowledge";

import {
  commitmentWaitOutcome,
  type CommitmentWaitOutcome,
  type ObservedReviewComment,
  type ResumedCommitmentRecord,
} from "./agent-commitment-wait.js";
import { subjectHistory } from "./agent-commitment-history.js";
import { closeFulfilledCommitments, type AnchorCheck } from "./agent-memory-closure.js";
import {
  readAgentMemory,
  type AgentMemoryEvidenceCheck,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
import { agentMemoryWritable } from "./knowledge-store-writability.js";

/**
 * The `Stop` gate's check of one agent's commitments (ADR-0696 part 1), provider-neutral. It reads
 * the agent's open commitments, runs one anchor check over what closes them and what they wait on,
 * closes each whose condition already holds as a `result`, and sorts the rest into actionable,
 * waiting, and unchecked. It records nothing itself: the caller records events only from what this
 * check confirmed.
 */
export interface GateCommitment {
  itemId: string;
  subject: string;
  closesOn: Anchor[];
}

/** A wait the check could not decide, and why; it keeps the commitment waiting. */
export interface UncheckedWait {
  itemId: string;
  subject: string;
  wait: AgentMemoryWait;
  reason: string;
}

export type CommitmentGateCheck =
  /** The store writes below schema 21: there is no memory, and the gate is off. */
  | { status: "off" }
  /** The store, or one of its memory items, could not be read; never a pass. */
  | { status: "unreadable" }
  | {
      status: "checked";
      /** Commitments whose closing condition held, now results. */
      closed: string[];
      actionable: GateCommitment[];
      unchecked: UncheckedWait[];
    };

export interface CommitmentGateInput {
  storage: KnowledgeStoreStorage;
  agentId: string;
  checkAnchors: AnchorCheck;
  checkEvidence: AgentMemoryEvidenceCheck;
  /** The `agent.commitment.resumed` records event resume (ADR-0696 part 2) wrote. */
  resumed: readonly ResumedCommitmentRecord[];
  /**
   * The reviews and comments observed on a wait's pull request, or null when the forge
   * observations could not be read; none until event resume reads them.
   */
  comments?: (wait: AgentMemoryWait) => readonly ObservedReviewComment[] | null;
  /** Agents whose sessions record none of their own forge calls (ADR-0696, commitment waits). */
  unrecordedAgents?: ReadonlySet<string>;
  now: Date;
}

const ENDED = { outcome: "ended" } as const;
/** The anchors one check covers: what closes each commitment, then what each waits on. */
function gateAnchors(commitments: readonly StoredAgentMemory[]): Anchor[] {
  const anchors = new Map<string, Anchor>();
  const add = (anchor: Anchor) => {
    if (anchors.size < ANCHOR_LIMIT) anchors.set(anchorKey(anchor), anchor);
  };
  for (const stored of commitments) stored.entry.closesOn.forEach(add);
  for (const stored of commitments) {
    const anchor = stored.entry.waitsOn?.anchor ?? null;
    if (anchor !== null) add(anchor);
  }
  return [...anchors.values()];
}

const isCommitment = (stored: StoredAgentMemory) => stored.entry.kind === "commitment";

/** Every agent's memory, or null when the store or one of its memory items does not read. */
async function readAll(storage: KnowledgeStoreStorage): Promise<StoredAgentMemory[] | null> {
  try {
    const { entries, unreadable } = await readAgentMemory(storage, null);
    return unreadable.length === 0 ? entries : null;
  } catch {
    return null;
  }
}

/** Sorts the agent's open commitments; null when a subject's history does not read. */
async function sortCommitments(
  input: CommitmentGateInput,
  all: readonly StoredAgentMemory[],
  states: ReadonlyMap<string, AnchorState>,
): Promise<{ actionable: GateCommitment[]; unchecked: UncheckedWait[] } | null> {
  const actionable: GateCommitment[] = [];
  const unchecked: UncheckedWait[] = [];
  for (const stored of all) {
    if (!isCommitment(stored) || stored.entry.agentId !== input.agentId) continue;
    const { itemId, entry } = stored;
    const wait = entry.waitsOn ?? null;
    let outcome: CommitmentWaitOutcome = ENDED;
    if (wait !== null) {
      const history = await subjectHistory(input.storage, entry.subject, all).catch(() => null);
      if (history === null) return null;
      outcome = commitmentWaitOutcome({
        itemId,
        wait,
        anchorStates: states,
        resumed: input.resumed,
        // Null, observations that could not be read, reaches the wait function as it is.
        comments: input.comments === undefined ? [] : input.comments(wait),
        history: history.versions,
        historyComplete: history.complete,
        ...(input.unrecordedAgents === undefined
          ? {}
          : { unrecordedAgents: input.unrecordedAgents }),
        now: input.now,
      });
      if (outcome.outcome === "unchecked")
        unchecked.push({ itemId, subject: entry.subject, wait, reason: outcome.reason });
    }
    // The entry's check shape (ADR-0693): an unchecked wait keeps the commitment waiting.
    const state = agentMemoryCommitmentState(entry, () =>
      outcome.outcome === "unchecked"
        ? { unchecked: outcome.reason }
        : { happened: outcome.outcome === "ended" },
    );
    if (state === "actionable")
      actionable.push({ itemId, subject: entry.subject, closesOn: entry.closesOn });
  }
  return { actionable, unchecked };
}

export async function checkCommitmentGate(
  input: CommitmentGateInput,
): Promise<CommitmentGateCheck> {
  let writable: boolean;
  try {
    writable = agentMemoryWritable(input.storage);
  } catch {
    return { status: "unreadable" };
  }
  if (!writable) return { status: "off" };
  const before = await readAll(input.storage);
  if (before === null) return { status: "unreadable" };
  const own = before.filter(
    (stored) => isCommitment(stored) && stored.entry.agentId === input.agentId,
  );
  if (own.length === 0) return { status: "checked", closed: [], actionable: [], unchecked: [] };
  const anchors = gateAnchors(own);
  const checked = anchors.length === 0 ? [] : await input.checkAnchors(anchors);
  const states = new Map(checked.map((state) => [anchorKey(state.anchor), state]));
  // A commitment whose condition already holds closes as a result instead of blocking.
  await closeFulfilledCommitments({
    storage: input.storage,
    checkAnchors: async () => checked,
    checkEvidence: input.checkEvidence,
    now: input.now,
    agentId: input.agentId,
  });
  const after = await readAll(input.storage);
  if (after === null) return { status: "unreadable" };
  const stillOpen = new Set(
    after
      .filter((stored) => isCommitment(stored) && stored.entry.agentId === input.agentId)
      .map((stored) => stored.itemId),
  );
  const closed = own.map((stored) => stored.itemId).filter((itemId) => !stillOpen.has(itemId));
  const sorted = await sortCommitments(input, after, states);
  return sorted === null ? { status: "unreadable" } : { status: "checked", closed, ...sorted };
}
