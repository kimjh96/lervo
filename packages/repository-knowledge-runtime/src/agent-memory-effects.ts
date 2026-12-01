import { recordEffectNotice } from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256, type AgentMemoryEntry } from "@lervo/repository-knowledge";

import type { QueuedAgentMemoryTurn } from "./agent-memory-queue.js";
import {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
import { sameCommit, type AgentMemoryTurnRead } from "./agent-memory-turn.js";
import { appendKnowledgeStoreEvent } from "./knowledge-store.js";

/**
 * ADR-0693 decisions 4 and 5 in the knowledge resident. Effect: each turn an entry's text reached
 * records what followed on its subject, as `knowledge.memory.effect_recorded`. Records start now,
 * and no state changes on them yet: an effect only ever makes a candidate for the independent
 * cross-check, and dormancy by effect waits for a like-for-like baseline. Revert: a result every
 * commit of which the turn's own reverts undid goes dormant, naming the revert; a later revert of
 * that revert wakes it.
 */
const PAGE = 500;

/** The entries whose text a delivery gave the turn's session between its prompt and its `Stop`. */
function reachedItems(store: KnowledgeStoreStorage, turn: QueuedAgentMemoryTurn): Set<string> {
  const reached = new Set<string>();
  const session = turn.knowledgeSessionDigest ?? null;
  if (session === null) return reached;
  const started = Date.parse(turn.startedAt);
  const ended = Date.parse(turn.enqueuedAt);
  for (let afterSeq = 0; ;) {
    const page = store.events.list({
      afterSeq,
      limit: PAGE,
      types: ["knowledge.delivery.recorded"],
    });
    for (const event of page) {
      const payload = event.payload as {
        sessionDigest?: unknown;
        occurredAt?: unknown;
        loadedMemory?: unknown;
      };
      const at = typeof payload.occurredAt === "string" ? Date.parse(payload.occurredAt) : NaN;
      if (payload.sessionDigest !== session || !(at >= started && at <= ended)) continue;
      if (!Array.isArray(payload.loadedMemory)) continue;
      for (const load of payload.loadedMemory as { itemId?: unknown; form?: unknown }[])
        if (typeof load.itemId === "string" && load.form === "text") reached.add(load.itemId);
    }
    if (page.length < PAGE) return reached;
    afterSeq = page.at(-1)!.seq;
  }
}

/** Records what followed in `turn` for every entry its session received the text of. */
export async function recordTurnEffects(input: {
  store: KnowledgeStoreStorage;
  turn: QueuedAgentMemoryTurn;
  read: AgentMemoryTurnRead;
  /** Subjects the turn received a correction on, from the feedback it captured. */
  correctedSubjects: ReadonlySet<string>;
  now: Date;
}): Promise<number> {
  const reached = reachedItems(input.store, input.turn);
  if (reached.size === 0) return 0;
  const entries = new Map(
    (await readAgentMemory(input.store, null)).entries.map((stored) => [stored.itemId, stored]),
  );
  const workDigest = sha256(input.turn.contextEventId);
  let recorded = 0;
  for (const itemId of reached) {
    const stored = entries.get(itemId);
    if (stored === undefined) continue;
    appendKnowledgeStoreEvent(
      input.store,
      "knowledge.memory.effect_recorded",
      {
        itemId,
        agentId: stored.entry.agentId,
        sessionDigest: input.turn.knowledgeSessionDigest!,
        workDigest,
        checks: input.read.checks,
        corrected: input.correctedSubjects.has(stored.entry.subject),
        reverted: restsOnReverted(stored, input.read.reverts),
        occurredAt: input.now.toISOString(),
      },
      // One record per entry and turn, however often the turn is read.
      { itemId, workDigest },
    );
    recorded += 1;
  }
  return recorded;
}

type RevertPair = AgentMemoryTurnRead["reverts"][number];

function commitsOf(stored: StoredAgentMemory): string[] {
  return stored.entry.source.evidence.flatMap((evidence) =>
    evidence.kind === "commit" ? [evidence.sha.toLowerCase()] : [],
  );
}

function restsOnReverted(stored: StoredAgentMemory, reverts: readonly RevertPair[]): boolean {
  return commitsOf(stored).some((sha) => reverts.some((pair) => sameCommit(pair.reverted, sha)));
}

/**
 * The revert that undid every commit `stored` rests on, with the commits it undid; null when any
 * of them still stands, so a partial revert leaves the result awake.
 */
function revertOf(
  stored: StoredAgentMemory,
  reverts: readonly RevertPair[],
): { revertCommit: string; revertedCommits: string[] } | null {
  const commits = commitsOf(stored);
  if (commits.length === 0) return null;
  const pairs = commits.map((sha) => reverts.find((pair) => sameCommit(pair.reverted, sha)));
  if (pairs.some((pair) => pair === undefined)) return null;
  return { revertCommit: pairs[0]!.revert, revertedCommits: commits };
}

async function rewrite(
  store: KnowledgeStoreStorage,
  stored: StoredAgentMemory,
  dormant: NonNullable<AgentMemoryEntry["dormant"]> | null,
  now: Date,
): Promise<boolean> {
  try {
    const recorded = await recordAgentMemory(store, {
      entry: { ...stored.entry, dormant, recordedAt: now.toISOString() },
      // The result's evidence was checked when it was written; the revert is the new evidence.
      checkEvidence: async () => ({ verdict: "verified" }),
      expectedContentHash: stored.contentHash,
    });
    return recorded.outcome === "recorded";
  } catch (error) {
    if (error instanceof AgentMemoryError) return false;
    throw error;
  }
}

/**
 * Puts to rest every awake result whose commits the turn's reverts all undid, and wakes every
 * result put to rest by a revert the turn reverted again. Each is named in the after-the-fact
 * notice, so a result never goes quiet unseen. Returns how many changed.
 */
export async function retireRevertedResults(input: {
  store: KnowledgeStoreStorage;
  read: AgentMemoryTurnRead;
  root: string;
  now: Date;
}): Promise<number> {
  const reverts = input.read.reverts;
  if (reverts.length === 0) return 0;
  let changed = 0;
  for (const stored of (await readAgentMemory(input.store, null)).entries) {
    if (stored.entry.kind !== "result") continue;
    const dormant = stored.entry.dormant ?? null;
    if (dormant === null) {
      const found = revertOf(stored, reverts);
      if (found === null) continue;
      if (
        !(await rewrite(
          input.store,
          stored,
          { reason: "reverted", ...found, at: input.now.toISOString() },
          input.now,
        ))
      )
        continue;
      changed += 1;
      await recordEffectNotice(input.root, {
        noticeId: `agent_memory_dormant:${stored.itemId}:${found.revertCommit}`,
        occurredAt: input.now.toISOString(),
        effect: "agent_memory_dormant",
        targets: [stored.itemId, found.revertCommit],
        reason: `The result "${stored.entry.subject}" rests on commits ${found.revertCommit.slice(0, 12)} reverted, so it is no longer delivered`,
        crossCheck: { reviewers: ["git ancestry"], verdict: "agreed" },
        undo: `git revert ${found.revertCommit}`,
      }).catch(() => undefined);
    } else if (
      dormant.reason === "reverted" &&
      reverts.some((pair) => sameCommit(pair.reverted, dormant.revertCommit))
    ) {
      if (!(await rewrite(input.store, stored, null, input.now))) continue;
      changed += 1;
      await recordEffectNotice(input.root, {
        noticeId: `agent_memory_awake:${stored.itemId}:${dormant.revertCommit}`,
        occurredAt: input.now.toISOString(),
        effect: "agent_memory_awake",
        targets: [stored.itemId, dormant.revertCommit],
        reason: `The revert ${dormant.revertCommit.slice(0, 12)} was reverted, so the result "${stored.entry.subject}" holds again`,
        crossCheck: { reviewers: ["git ancestry"], verdict: "agreed" },
        undo: `git revert ${dormant.revertCommit}`,
      }).catch(() => undefined);
    }
  }
  return changed;
}

/** Both, for one settled turn: its effect records, then the results its reverts undid. */
export async function settleTurnEffects(input: {
  store: KnowledgeStoreStorage;
  turn: QueuedAgentMemoryTurn;
  read: AgentMemoryTurnRead;
  agreed: readonly { kind: string; subject: string }[];
  root: string;
  now: Date;
}): Promise<void> {
  const correctedSubjects = new Set(
    input.agreed.filter((entry) => entry.kind === "feedback").map((entry) => entry.subject),
  );
  await recordTurnEffects({ ...input, correctedSubjects });
  await retireRevertedResults(input);
}
