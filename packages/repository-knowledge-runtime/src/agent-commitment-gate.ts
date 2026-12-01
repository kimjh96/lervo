import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  ANCHOR_LIMIT,
  agentMemoryCommitmentState,
  anchorKey,
  canonicalJson,
  parseAgentMemoryEntry,
  type AgentMemoryEntry,
  type AgentMemoryWait,
  type AgentMemoryWaitEvent,
  type Anchor,
  type AnchorState,
} from "@lervo/repository-knowledge";

import { closeFulfilledCommitments, type AnchorCheck } from "./agent-memory-closure.js";
import {
  readAgentMemory,
  type AgentMemoryEvidenceCheck,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";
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

/** An `agent.commitment.resumed` record, as the gate reads it (ADR-0695, "Events"). */
export interface ResumedCommitmentRecord {
  readonly itemId: string;
  readonly event: AgentMemoryWaitEvent;
  /** For `room_answered`: the agent that answered; null otherwise. */
  readonly fromAgentId: string | null;
  readonly occurredAt: string;
}

/**
 * One version of an item on the commitment's subject, of the holder or any other agent: every
 * agent's current version, and the earlier ones the store keeps, oldest first. A giver's hand-off
 * `decision` and its `recordedAt` are here, so the holder chain can be followed back.
 */
export interface CommitmentHistoryVersion {
  readonly itemId: string;
  readonly version: number;
  readonly entry: AgentMemoryEntry;
  /** Whether this is the item's current version. */
  readonly current: boolean;
}

export type CommitmentWaitOutcome =
  | { readonly outcome: "ended" }
  | { readonly outcome: "waiting" }
  | { readonly outcome: "unchecked"; readonly reason: string };

export interface CommitmentWaitInput {
  /** The waiting commitment's item. */
  readonly itemId: string;
  readonly wait: AgentMemoryWait;
  /** The anchor check's answers, keyed by `anchorKey`. */
  readonly anchorStates: ReadonlyMap<string, AnchorState>;
  readonly resumed: readonly ResumedCommitmentRecord[];
  readonly history: readonly CommitmentHistoryVersion[];
  readonly now: Date;
}

export interface CommitmentGateInput {
  storage: KnowledgeStoreStorage;
  agentId: string;
  checkAnchors: AnchorCheck;
  checkEvidence: AgentMemoryEvidenceCheck;
  /** The `agent.commitment.resumed` records event resume (ADR-0695 part 2) wrote. */
  resumed: readonly ResumedCommitmentRecord[];
  now: Date;
}

const ENDED = { outcome: "ended" } as const;
const WAITING = { outcome: "waiting" } as const;
/** Versions of one item the gate reads back, newest first: far more than hand-offs repeat. */
const HISTORY_VERSIONS = 32;

/**
 * Two agents hold one commitment when their current commitments share the subject and an
 * identical wait, `since` included, which only `hand` copies: its second write failed.
 */
function heldTwice(input: CommitmentWaitInput): boolean {
  const same = canonicalJson(input.wait);
  const mine = input.history.find((version) => version.itemId === input.itemId)?.entry.agentId;
  return input.history.some(
    (version) =>
      version.current &&
      version.itemId !== input.itemId &&
      version.entry.agentId !== mine &&
      version.entry.kind === "commitment" &&
      canonicalJson(version.entry.waitsOn ?? null) === same,
  );
}

/** Whether event resume recorded the awaited event for this item after the wait began. */
function resumedSince(input: CommitmentWaitInput): boolean {
  const since = Date.parse(input.wait.since);
  return input.resumed.some(
    (record) =>
      record.itemId === input.itemId &&
      record.event === input.wait.event &&
      Date.parse(record.occurredAt) > since &&
      (input.wait.event !== "room_answered" || record.fromAgentId === input.wait.fromAgentId),
  );
}

/** A state-like wait's outcome from the anchor check's answer. */
function stateOutcome(
  wait: AgentMemoryWait,
  state: AnchorState | undefined,
): CommitmentWaitOutcome {
  // A tag that names nothing yet is left out of the check: it is not published.
  if (state === undefined)
    return wait.event === "tag_published"
      ? WAITING
      : { outcome: "unchecked", reason: "not_checked" };
  if (state.verdict === "unverified") return { outcome: "unchecked", reason: state.reason };
  const now = state.now;
  const held =
    wait.event === "pr_merged"
      ? now.kind === "pull_request" && now.pullRequest.state === "merged"
      : wait.event === "pr_closed"
        ? now.kind === "pull_request" && now.pullRequest.state === "closed"
        : now.kind === "tag" && now.commit !== null;
  return held ? ENDED : WAITING;
}

/**
 * Whether a commitment's wait ended, still waits, or could not be checked (ADR-0695, "When a wait
 * ends"). The one place the gate decides it; event resume extends it with CI state and
 * `no_checks`. `pr_merged`, `pr_closed`, and `tag_published` are states, read from the anchor
 * check. `ci_completed`, `review_commented`, and `room_answered` end only on a matching
 * `agent.commitment.resumed` record; until event resume records one they wait, which neither
 * blocks the turn nor passes it unchecked.
 */
export function commitmentWaitOutcome(input: CommitmentWaitInput): CommitmentWaitOutcome {
  if (heldTwice(input)) return { outcome: "unchecked", reason: "handoff_incomplete" };
  if (resumedSince(input)) return ENDED;
  const { wait } = input;
  switch (wait.event) {
    case "pr_merged":
    case "pr_closed":
    case "tag_published":
      return stateOutcome(
        wait,
        wait.anchor === null ? undefined : input.anchorStates.get(anchorKey(wait.anchor)),
      );
    case "ci_completed":
    case "review_commented":
    case "room_answered":
      return WAITING;
  }
}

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

/** Every version of the items on `subject`, oldest first; throws when one does not read. */
async function subjectHistory(
  storage: KnowledgeStoreStorage,
  subject: string,
  all: readonly StoredAgentMemory[],
): Promise<CommitmentHistoryVersion[]> {
  const ledger = readKnowledgeStore(storage);
  const versions: CommitmentHistoryVersion[] = [];
  for (const stored of all) {
    if (stored.entry.subject !== subject) continue;
    const changes = (ledger.history.get(stored.itemId) ?? []).slice(-HISTORY_VERSIONS);
    for (const change of changes) {
      if (change.contentHash === null) continue;
      const current = change === changes.at(-1);
      const entry = current
        ? stored.entry
        : parseAgentMemoryEntry(await readKnowledgeContent(storage, change.contentHash));
      if (entry === null) throw new Error("An agent memory version does not read.");
      versions.push({ itemId: stored.itemId, version: change.version, entry, current });
    }
  }
  return versions.sort((left, right) => left.version - right.version);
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
        history,
        now: input.now,
      });
      if (outcome.outcome === "unchecked")
        unchecked.push({ itemId, subject: entry.subject, wait, reason: outcome.reason });
    }
    const state = agentMemoryCommitmentState(entry, () =>
      outcome.outcome === "ended" ? true : outcome.outcome === "waiting" ? false : "unknown",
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
