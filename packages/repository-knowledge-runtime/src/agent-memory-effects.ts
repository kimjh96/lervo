import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";

import type { QueuedAgentMemoryTurn } from "./agent-memory-queue.js";
import {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type StoredAgentMemory,
} from "./agent-memory-store.js";
import type { AgentMemoryTurnRead } from "./agent-memory-turn.js";
import { appendKnowledgeStoreEvent } from "./knowledge-store.js";

/**
 * ADR-0693 decisions 4 and 5 in the knowledge resident. Effect: each turn an entry's text reached
 * records what followed on its subject, as `knowledge.memory.effect_recorded`. Records start now,
 * and no state changes on them yet: an effect only ever makes a candidate for the independent
 * cross-check, and dormancy by effect waits for a like-for-like baseline. Revert: a result whose
 * commit the turn reverted goes dormant, with the revert as evidence.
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

function restsOnReverted(stored: StoredAgentMemory, reverts: readonly string[]): boolean {
  return stored.entry.source.evidence.some(
    (evidence) => evidence.kind === "commit" && reverts.some((sha) => sha.startsWith(evidence.sha)),
  );
}

/** Puts to rest every awake result that rests on a commit the turn reverted; returns how many. */
export async function retireRevertedResults(input: {
  store: KnowledgeStoreStorage;
  read: AgentMemoryTurnRead;
  now: Date;
}): Promise<number> {
  if (input.read.reverts.length === 0) return 0;
  let retired = 0;
  for (const stored of (await readAgentMemory(input.store, null)).entries) {
    if (stored.entry.kind !== "result" || (stored.entry.dormant ?? null) !== null) continue;
    const revertCommit = stored.entry.source.evidence
      .filter((evidence) => evidence.kind === "commit")
      .map((evidence) => input.read.reverts.find((sha) => sha.startsWith(evidence.sha)))
      .find((sha) => sha !== undefined);
    if (revertCommit === undefined) continue;
    try {
      const recorded = await recordAgentMemory(input.store, {
        entry: {
          ...stored.entry,
          dormant: { reason: "reverted", revertCommit, at: input.now.toISOString() },
          recordedAt: input.now.toISOString(),
        },
        // The result's evidence was checked when it was written; the revert is the new evidence.
        checkEvidence: async () => ({ verdict: "verified" }),
      });
      if (recorded.outcome === "recorded") retired += 1;
    } catch (error) {
      if (!(error instanceof AgentMemoryError)) throw error;
    }
  }
  return retired;
}

/** Both, for one settled turn: its effect records, then the results its reverts undid. */
export async function settleTurnEffects(input: {
  store: KnowledgeStoreStorage;
  turn: QueuedAgentMemoryTurn;
  read: AgentMemoryTurnRead;
  agreed: readonly { kind: string; subject: string }[];
  now: Date;
}): Promise<void> {
  const correctedSubjects = new Set(
    input.agreed.filter((entry) => entry.kind === "feedback").map((entry) => entry.subject),
  );
  await recordTurnEffects({ ...input, correctedSubjects });
  await retireRevertedResults(input);
}
