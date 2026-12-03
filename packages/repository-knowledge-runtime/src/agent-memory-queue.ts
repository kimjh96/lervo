import { mkdir, readdir, rename, rm, utimes } from "node:fs/promises";
import { resolve } from "node:path";

import { parseProposedAgentMemory, type ProposedAgentMemory } from "@lervo/repository-knowledge";

import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";
import { validTranscriptPosition, type QueuedTerminalSkillTurn } from "./terminal-skill-queue.js";

/**
 * The agent turns waiting for ADR-0693 capture: one private record per turn an agent's `Stop`
 * settled, with the agent, its conversation, the transcript range, and the commits the turn
 * spans. Paths and offsets stay in ignored host state. A turn waits here until the resident has
 * read it, however long that takes and however many wait: while agents work, the host admits few
 * background calls (ADR-0675), and the queue catches up when they rest. A turn the resident cannot
 * settle is held with its reason, never dropped silently.
 */
export const AGENT_MEMORY_QUEUE = ".lervo/state/knowledge/agent-memory/queue";
/** Queue records that do not read, kept apart so that nothing unprocessed is deleted. */
export const AGENT_MEMORY_UNREADABLE = ".lervo/state/knowledge/agent-memory/unreadable";
/** Turns no call could settle, kept apart: a long provider failure can end turns that read well. */
export const AGENT_MEMORY_ABANDONED = ".lervo/state/knowledge/agent-memory/abandoned";
const EVENT = /^evt_[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/u;
const HASH = /^sha256:[a-f0-9]{64}$/u;
const AGENT_ID = /^agt_[a-f0-9]{24}$/u;
const WORKSPACE_ID = /^wsp_[a-f0-9]{24}$/u;
const REVISION = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

/** Why a turn waits: a provider or capacity deferral, or a step that failed and is retried. */
export type AgentMemoryHoldReason =
  | "provider_deferred"
  | "capture_failed"
  | "cross_check_failed"
  | "cross_check_unsettled"
  | "evidence_unverified";

export interface QueuedAgentMemoryTurn {
  schemaVersion: 1;
  agentId: string;
  workspaceId: string | null;
  provider: QueuedTerminalSkillTurn["provider"];
  providerSessionDigest: string;
  /**
   * sha256 of the provider session id, as knowledge deliveries name the session, so the turn's
   * effect can be matched with what reached it; absent on a turn queued before it was kept.
   */
  knowledgeSessionDigest?: string | null;
  contextEventId: string;
  start: QueuedTerminalSkillTurn["start"];
  end: QueuedTerminalSkillTurn["end"];
  /** The turn's span: from its prompt to its `Stop`. */
  startedAt: string;
  enqueuedAt: string;
  revisionBefore: string | null;
  revisionAfter: string | null;
  held: { reason: AgentMemoryHoldReason; attempts: number; at: string } | null;
  /**
   * What the capture call proposed, kept until the cross-check has read it: the two calls can be
   * a share interval apart. Absent until then. It holds entry text, in this private record only.
   */
  proposed?: ProposedAgentMemory[];
}

/** `turn` with its proposals, or without them when they do not read, so it is proposed again. */
function withReadProposals(turn: QueuedAgentMemoryTurn): QueuedAgentMemoryTurn {
  const { proposed, ...rest } = turn;
  if (proposed === undefined) return turn;
  try {
    return { ...rest, proposed: proposed.map(parseProposedAgentMemory) };
  } catch {
    return rest;
  }
}

function validTurn(value: unknown): value is QueuedAgentMemoryTurn {
  const turn = value as QueuedAgentMemoryTurn | null;
  return (
    turn !== null &&
    typeof turn === "object" &&
    turn.schemaVersion === 1 &&
    AGENT_ID.test(turn.agentId) &&
    (turn.workspaceId === null || WORKSPACE_ID.test(turn.workspaceId)) &&
    (turn.provider === "claude" || turn.provider === "codex") &&
    HASH.test(turn.providerSessionDigest) &&
    (turn.knowledgeSessionDigest == null || HASH.test(turn.knowledgeSessionDigest)) &&
    EVENT.test(turn.contextEventId) &&
    (turn.start === null || validTranscriptPosition(turn.start)) &&
    (turn.end === null || validTranscriptPosition(turn.end)) &&
    Number.isFinite(Date.parse(turn.startedAt)) &&
    Number.isFinite(Date.parse(turn.enqueuedAt)) &&
    (turn.revisionBefore === null || REVISION.test(turn.revisionBefore)) &&
    (turn.revisionAfter === null || REVISION.test(turn.revisionAfter))
  );
}

/** Queues one settled agent turn; best effort, because capture can never fail a `Stop`. */
export async function enqueueAgentMemoryTurn(
  root: string,
  turn: Omit<QueuedAgentMemoryTurn, "schemaVersion" | "held" | "proposed">,
): Promise<boolean> {
  const record: QueuedAgentMemoryTurn = { schemaVersion: 1, ...turn, held: null };
  if (!validTurn(record)) return false;
  try {
    await writePrivate(root, AGENT_MEMORY_QUEUE, `${record.contextEventId}.json`, record);
    return true;
  } catch {
    return false;
  }
}

/**
 * Every queued turn, oldest first. A record that does not read is moved to
 * `AGENT_MEMORY_UNREADABLE`; the count moved is returned so a cycle can report it.
 */
export async function listAgentMemoryTurns(
  root: string,
): Promise<{ turns: QueuedAgentMemoryTurn[]; setAside: number }> {
  const directory = resolve(root, AGENT_MEMORY_QUEUE);
  let names: string[];
  try {
    names = (await readdir(directory)).filter((name) => /^evt_[\w-]+\.json$/u.test(name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { turns: [], setAside: 0 };
    throw error;
  }
  const turns: QueuedAgentMemoryTurn[] = [];
  let setAside = 0;
  for (const name of names) {
    const value = await readPrivate(resolve(directory, name));
    if (validTurn(value) && name === `${value.contextEventId}.json`)
      turns.push(withReadProposals(value));
    else if (await moveAside(root, name, AGENT_MEMORY_UNREADABLE)) setAside += 1;
  }
  turns.sort((left, right) => left.enqueuedAt.localeCompare(right.enqueuedAt));
  return { turns, setAside };
}

/**
 * Moves a record out of the queue into `directory`; false when it stays to be tried again. The
 * record's modification time becomes the move's, so the backlog can tell when it was set aside.
 */
async function moveAside(root: string, name: string, directory: string): Promise<boolean> {
  try {
    await mkdir(resolve(root, directory), { recursive: true, mode: 0o700 });
    await rename(resolve(root, AGENT_MEMORY_QUEUE, name), resolve(root, directory, name));
  } catch {
    return false;
  }
  const now = new Date();
  await utimes(resolve(root, directory, name), now, now).catch(() => undefined);
  return true;
}

/** Takes a turn no call could settle out of the queue and keeps its record. */
export async function abandonAgentMemoryTurn(root: string, contextEventId: string): Promise<void> {
  if (!EVENT.test(contextEventId)) return;
  await moveAside(root, `${contextEventId}.json`, AGENT_MEMORY_ABANDONED);
}

/** Keeps a turn's proposals until the cross-check reads them. */
export async function keepAgentMemoryProposals(
  root: string,
  turn: QueuedAgentMemoryTurn,
  proposed: ProposedAgentMemory[],
): Promise<QueuedAgentMemoryTurn> {
  const kept = { ...turn, proposed };
  await writePrivate(root, AGENT_MEMORY_QUEUE, `${turn.contextEventId}.json`, kept);
  return kept;
}

export async function removeAgentMemoryTurn(root: string, contextEventId: string): Promise<void> {
  if (!EVENT.test(contextEventId)) return;
  await rm(resolve(root, AGENT_MEMORY_QUEUE, `${contextEventId}.json`), { force: true });
}

/**
 * Keeps a turn queued with why it waits, so the next cycle retries it and the reason is visible.
 * A provider deferral is not the turn's failure, so it never counts as an attempt.
 */
export async function holdAgentMemoryTurn(
  root: string,
  turn: QueuedAgentMemoryTurn,
  reason: AgentMemoryHoldReason,
  now: Date,
): Promise<void> {
  await writePrivate(root, AGENT_MEMORY_QUEUE, `${turn.contextEventId}.json`, {
    ...turn,
    held: {
      reason,
      attempts: (turn.held?.attempts ?? 0) + (reason === "provider_deferred" ? 0 : 1),
      at: now.toISOString(),
    },
  });
}
