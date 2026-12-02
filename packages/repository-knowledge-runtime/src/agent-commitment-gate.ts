import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  ANCHOR_LIMIT,
  agentMemoryCommitmentState,
  agentMemoryWaitRetired,
  anchorKey,
  type AgentMemoryWait,
  type Anchor,
} from "@lervo/repository-knowledge";

import {
  commitmentWaitOutcome,
  type AnswerDelivered,
  type CommitmentWaitOutcome,
} from "./agent-commitment-wait.js";
import { closeFulfilledCommitments, type AnchorCheck } from "./agent-memory-closure.js";
import {
  readAgentMemory,
  type AgentMemoryEvidenceCheck,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
import { agentMemoryWritable } from "./knowledge-store-writability.js";

/**
 * The `Stop` gate's check of one agent's commitments (ADR-0696 part 1), provider-neutral. It reads
 * the agent's open commitments, runs one anchor check over what closes them,
 * closes each whose condition already holds as a `result`, and sorts the rest into actionable,
 * waiting, and unchecked. It records nothing itself: the caller records events only from what this
 * check confirmed.
 */
export interface GateCommitment {
  itemId: string;
  subject: string;
  closesOn: Anchor[];
  /** The wait Lervo no longer watches (ADR-0699), which the holder must settle; null otherwise. */
  retiredWait: AgentMemoryWait | null;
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
  /** Messages between agents that were delivered, which end a wait on an answer. */
  answers: readonly AnswerDelivered[];
  now: Date;
}

const ENDED = { outcome: "ended" } as const;
/** The anchors one check covers: what closes each commitment. */
function gateAnchors(commitments: readonly StoredAgentMemory[]): Anchor[] {
  const anchors = new Map<string, Anchor>();
  for (const anchor of commitments.flatMap((stored) => stored.entry.closesOn))
    if (anchors.size < ANCHOR_LIMIT) anchors.set(anchorKey(anchor), anchor);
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

/** Sorts the agent's open commitments into what it can act on and what could not be checked. */
function sortCommitments(
  input: CommitmentGateInput,
  all: readonly StoredAgentMemory[],
): { actionable: GateCommitment[]; unchecked: UncheckedWait[] } {
  const actionable: GateCommitment[] = [];
  const unchecked: UncheckedWait[] = [];
  for (const stored of all) {
    if (!isCommitment(stored) || stored.entry.agentId !== input.agentId) continue;
    const { itemId, entry } = stored;
    const { agentId, subject } = entry;
    const wait = entry.waitsOn ?? null;
    const outcome: CommitmentWaitOutcome =
      wait === null
        ? ENDED
        : commitmentWaitOutcome({ itemId, agentId, subject, wait, answers: input.answers, all });
    if (wait !== null && outcome.outcome === "unchecked")
      unchecked.push({ itemId, subject, wait, reason: outcome.reason });
    // The entry's check shape (ADR-0693): an unchecked wait keeps the commitment waiting.
    const state = agentMemoryCommitmentState(entry, () =>
      outcome.outcome === "unchecked"
        ? { unchecked: outcome.reason }
        : { happened: outcome.outcome === "ended" },
    );
    const retiredWait = wait !== null && agentMemoryWaitRetired(wait) ? wait : null;
    if (state === "actionable")
      actionable.push({ itemId, subject, closesOn: entry.closesOn, retiredWait });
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
  return { status: "checked", closed, ...sortCommitments(input, after) };
}
