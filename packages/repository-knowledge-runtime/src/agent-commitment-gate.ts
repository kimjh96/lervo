import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  ANCHOR_LIMIT,
  agentMemoryCommitmentState,
  anchorKey,
  canonicalJson,
  type AgentMemoryWait,
  type Anchor,
  type AnchorState,
} from "@lervo/repository-knowledge";

import { closeFulfilledCommitments, type AnchorCheck } from "./agent-memory-closure.js";
import {
  readAgentMemory,
  type AgentMemoryEvidenceCheck,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
import { agentMemoryWritable } from "./knowledge-store-writability.js";

/**
 * The `Stop` gate's check of one agent's commitments (ADR-0695 part 1), provider-neutral. It reads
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
  /**
   * Whether an `agent.commitment.resumed` event for `itemId` was recorded after `wait.since`: how
   * the gate learns that an event-like wait (`ci_completed`, `review_commented`, `room_answered`)
   * ended, from event resume (ADR-0695 part 2).
   */
  resumed: (itemId: string, wait: AgentMemoryWait) => boolean;
  now: Date;
}

type WaitOutcome = { happened: true } | { happened: false } | { unchecked: string };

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

/** Whether a state-like wait's state holds, from the anchor check's answer. */
function stateOutcome(wait: AgentMemoryWait, state: AnchorState | undefined): WaitOutcome {
  if (state === undefined)
    // A tag that names nothing yet is left out of the check: it is not published.
    return wait.event === "tag_published" ? { happened: false } : { unchecked: "not_checked" };
  if (state.verdict === "unverified") return { unchecked: state.reason };
  const now = state.now;
  switch (wait.event) {
    case "pr_merged":
      return { happened: now.kind === "pull_request" && now.pullRequest.state === "merged" };
    case "pr_closed":
      return { happened: now.kind === "pull_request" && now.pullRequest.state === "closed" };
    case "tag_published":
      return { happened: now.kind === "tag" && now.commit !== null };
    default:
      return { happened: false };
  }
}

/**
 * Two agents hold one commitment when their commitments share the subject and an identical wait,
 * `since` included, which only `hand` copies: its second write failed (ADR-0695 part 2).
 */
function heldTwice(stored: StoredAgentMemory, open: readonly StoredAgentMemory[]): boolean {
  const wait = stored.entry.waitsOn ?? null;
  if (wait === null) return false;
  const same = canonicalJson(wait);
  return open.some(
    (other) =>
      other.entry.agentId !== stored.entry.agentId &&
      other.entry.subject === stored.entry.subject &&
      canonicalJson(other.entry.waitsOn ?? null) === same,
  );
}

function waitOutcome(
  stored: StoredAgentMemory,
  wait: AgentMemoryWait,
  states: ReadonlyMap<string, AnchorState>,
  open: readonly StoredAgentMemory[],
  resumed: CommitmentGateInput["resumed"],
): WaitOutcome {
  if (heldTwice(stored, open)) return { unchecked: "handoff_incomplete" };
  if (resumed(stored.itemId, wait)) return { happened: true };
  switch (wait.event) {
    case "pr_merged":
    case "pr_closed":
    case "tag_published":
      return stateOutcome(
        wait,
        wait.anchor === null ? undefined : states.get(anchorKey(wait.anchor)),
      );
    default:
      // Event resume (part 2) records when these happened; until it does, the commitment waits.
      return { happened: false };
  }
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
  const open = after.filter(isCommitment);
  const stillOpen = new Set(
    open.filter((stored) => stored.entry.agentId === input.agentId).map((stored) => stored.itemId),
  );
  const closed = own.map((stored) => stored.itemId).filter((itemId) => !stillOpen.has(itemId));
  const actionable: GateCommitment[] = [];
  const unchecked: UncheckedWait[] = [];
  for (const stored of open) {
    if (stored.entry.agentId !== input.agentId) continue;
    const outcomes = new Map<AgentMemoryWait, WaitOutcome>();
    const state = agentMemoryCommitmentState(stored.entry, (wait) => {
      const outcome = waitOutcome(stored, wait, states, open, input.resumed);
      outcomes.set(wait, outcome);
      return "unchecked" in outcome ? "unknown" : outcome.happened;
    });
    const { itemId, entry } = stored;
    if (state === "actionable")
      actionable.push({ itemId, subject: entry.subject, closesOn: entry.closesOn });
    for (const [wait, outcome] of outcomes)
      if ("unchecked" in outcome)
        unchecked.push({ itemId, subject: entry.subject, wait, reason: outcome.unchecked });
  }
  return { status: "checked", closed, actionable, unchecked };
}
