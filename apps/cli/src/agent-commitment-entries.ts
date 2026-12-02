// The entries `lervo agent commitment` writes (ADR-0696 part 1): each one an ADR-0693 entry on
// the caller's subject, recorded through the same store write and evidence check as
// `lervo agent memory record`. Nothing here reads the store or the forge.
import {
  AGENT_MEMORY_WITHDRAWN_TEXT,
  agentMemoryHandOffText,
  anchorKey,
  ANCHOR_LIMIT,
  type AgentMemoryEntry,
  type AgentMemoryEvidence,
  type AgentMemoryWait,
  type Anchor,
} from "@lervo/repository-knowledge";

/** Who records: the hosted session's agent, its conversation, and its session's digest. */
export interface CommitmentCaller {
  readonly agentId: string;
  readonly workspaceId: string | null;
  readonly sessionDigest: string | null;
}

function recorded(caller: CommitmentCaller, evidence: AgentMemoryEvidence[]) {
  return {
    origin: "agent_record" as const,
    sessionDigest: caller.sessionDigest,
    workDigest: null,
    evidence,
  };
}

/** `add`: new work the caller takes on, closed by `closesOn`, waiting on nothing. */
export function addedCommitment(
  caller: CommitmentCaller,
  input: { subject: string; text: string; closesOn: Anchor[]; anchors: Anchor[]; now: Date },
): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId: caller.agentId,
    workspaceId: caller.workspaceId,
    subject: input.subject,
    kind: "commitment",
    text: input.text,
    scope: { paths: [], actions: [] },
    source: recorded(caller, []),
    anchors: input.anchors,
    closesOn: input.closesOn,
    waitsOn: null,
    level: "agent",
    recordedAt: input.now.toISOString(),
  };
}

/** `done`: the commitment becomes a result on the same subject, its evidence named. */
export function doneCommitment(
  caller: CommitmentCaller,
  held: AgentMemoryEntry,
  evidence: AgentMemoryEvidence[],
  now: Date,
): AgentMemoryEntry {
  return {
    ...held,
    kind: "result",
    source: recorded(caller, evidence),
    closesOn: [],
    waitsOn: null,
    recordedAt: now.toISOString(),
  };
}

/** `wait`: the commitment now waits on `wait`, which begins when the command runs. */
export function waitingCommitment(
  caller: CommitmentCaller,
  held: AgentMemoryEntry,
  wait: AgentMemoryWait,
  now: Date,
): AgentMemoryEntry {
  return { ...held, source: recorded(caller, []), waitsOn: wait, recordedAt: now.toISOString() };
}

/** The commitment's anchors and what closes it, as one bounded list a `decision` keeps. */
function keptAnchors(held: AgentMemoryEntry): Anchor[] {
  const anchors = new Map<string, Anchor>();
  for (const anchor of [...held.anchors, ...held.closesOn])
    if (anchors.size < ANCHOR_LIMIT) anchors.set(anchorKey(anchor), anchor);
  return [...anchors.values()];
}

/**
 * `withdraw`: a commitment Lervo captured from a turn that held none becomes a `decision` saying
 * so. It keeps the anchors, so the decision stays tied to the one turn it corrects.
 */
export function withdrawnCommitment(
  caller: CommitmentCaller,
  held: AgentMemoryEntry,
  now: Date,
): AgentMemoryEntry {
  return {
    ...held,
    kind: "decision",
    text: AGENT_MEMORY_WITHDRAWN_TEXT,
    source: recorded(caller, []),
    anchors: keptAnchors(held),
    closesOn: [],
    waitsOn: null,
    recordedAt: now.toISOString(),
  };
}

/**
 * `hand`: the receiver's commitment keeps the giver's subject, text, `closesOn`, and `waitsOn`,
 * `since` included, so the wait neither restarts nor drops; the giver's `decision` names the
 * receiver and keeps the anchors, `closesOn` among them. Both carry one hand-off time.
 */
export function handedCommitment(
  caller: CommitmentCaller,
  held: AgentMemoryEntry,
  receiverId: string,
  now: Date,
): { receiver: AgentMemoryEntry; giver: AgentMemoryEntry } {
  const at = now.toISOString();
  return {
    receiver: { ...held, agentId: receiverId, source: recorded(caller, []), recordedAt: at },
    giver: {
      ...held,
      kind: "decision",
      text: agentMemoryHandOffText(receiverId),
      source: recorded(caller, []),
      anchors: keptAnchors(held),
      closesOn: [],
      waitsOn: null,
      recordedAt: at,
    },
  };
}
