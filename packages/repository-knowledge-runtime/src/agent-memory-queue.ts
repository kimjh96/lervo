import { readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";
import { validTranscriptPosition, type QueuedTerminalSkillTurn } from "./terminal-skill-queue.js";

/**
 * The agent turns waiting for ADR-0693 capture: one private record per turn an agent's `Stop`
 * settled, with the agent, its conversation, the transcript range, and the commits the turn
 * spans. Paths and offsets stay in ignored host state. A turn the resident cannot settle is held
 * with its reason, never dropped silently; a held turn is retried until it expires.
 */
export const AGENT_MEMORY_QUEUE = ".lervo/state/knowledge/agent-memory/queue";
const MAXIMUM_TURNS = 64;
const RETENTION_MS = 24 * 3_600_000;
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
  /**
   * The knowledge store's last event sequence when the turn's prompt came, so a delivery the turn
   * received has a later one (pli_0411f564). Absent or null when the prompt could not read it, as
   * on a turn queued before it was kept.
   */
  knowledgeSeqAtPrompt?: number | null;
  start: QueuedTerminalSkillTurn["start"];
  end: QueuedTerminalSkillTurn["end"];
  /** The turn's span: from its prompt to its `Stop`. */
  startedAt: string;
  enqueuedAt: string;
  revisionBefore: string | null;
  revisionAfter: string | null;
  held: { reason: AgentMemoryHoldReason; attempts: number; at: string } | null;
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
    (turn.knowledgeSeqAtPrompt == null ||
      (Number.isSafeInteger(turn.knowledgeSeqAtPrompt) && turn.knowledgeSeqAtPrompt >= 0)) &&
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
  turn: Omit<QueuedAgentMemoryTurn, "schemaVersion" | "held">,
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
 * The queued turns, oldest first. Expired and malformed records are removed, and beyond the
 * bound the oldest go first; the count removed is returned so a cycle can report it.
 */
export async function listAgentMemoryTurns(
  root: string,
  now: Date,
): Promise<{ turns: QueuedAgentMemoryTurn[]; expired: number }> {
  const directory = resolve(root, AGENT_MEMORY_QUEUE);
  let names: string[];
  try {
    names = (await readdir(directory)).filter((name) => /^evt_[\w-]+\.json$/u.test(name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { turns: [], expired: 0 };
    throw error;
  }
  const turns: QueuedAgentMemoryTurn[] = [];
  let expired = 0;
  for (const name of names) {
    const value = await readPrivate(root, AGENT_MEMORY_QUEUE, name);
    const age = validTurn(value) ? now.getTime() - Date.parse(value.enqueuedAt) : Infinity;
    if (validTurn(value) && name === `${value.contextEventId}.json` && age < RETENTION_MS)
      turns.push(value);
    else if (age >= 0) {
      await rm(resolve(directory, name), { force: true });
      expired += 1;
    }
  }
  turns.sort((left, right) => left.enqueuedAt.localeCompare(right.enqueuedAt));
  for (const turn of turns.splice(0, Math.max(0, turns.length - MAXIMUM_TURNS))) {
    await removeAgentMemoryTurn(root, turn.contextEventId);
    expired += 1;
  }
  return { turns, expired };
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
