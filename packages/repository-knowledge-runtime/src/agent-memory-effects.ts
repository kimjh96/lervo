import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { agentMemoryWrittenAt, sha256 } from "@lervo/repository-knowledge";

import type { QueuedAgentMemoryTurn } from "./agent-memory-queue.js";
import { readAgentMemory, type StoredAgentMemory } from "./agent-memory-store.js";
import { sameCommit, type AgentMemoryTurnRead } from "./agent-memory-turn.js";
import { appendKnowledgeStoreEvent } from "./knowledge-store.js";

/**
 * ADR-0693 decisions 4 and 5 in the knowledge resident. Effect: each turn an entry's text reached
 * records what followed on its subject, as `knowledge.memory.effect_recorded`. Records start now,
 * and no state changes on them yet: an effect only ever makes a candidate for the independent
 * cross-check, and dormancy by effect waits for a like-for-like baseline. Whether the turn reverted
 * a commit an entry rests on is recorded with it; dormancy itself is decided from the base branch
 * (agent-memory-reverts.ts).
 */
const PAGE = 500;

/** What one read of the deliveries found for a cycle's turns. */
export interface ReachedItems {
  /** For each turn, by `contextEventId`, the entries whose text reached its session. */
  readonly byTurn: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * Turns whose prompt did not keep the store's sequence, so the read started at the store's first
   * delivery for them; 0 when every turn's window was known.
   */
  readonly fromStart: number;
}

/**
 * For each turn, by `contextEventId`, the entries whose text a delivery gave its session between
 * its prompt and its `Stop`. The deliveries are read once for all the turns of a cycle: one read
 * per turn cost a full read of the store's deliveries each, 81 s under the resident's Background
 * priority on the axli store of 89,729 deliveries, so a cycle of 49 turns held its stage for over
 * an hour (pli_8eed97c4). The read lists only the deliveries after the lowest store sequence the
 * turns kept at their prompts, through the store's per-type sequence index, so its cost follows
 * the turns' windows, not the store's history (pli_0411f564). A turn that kept none is read from the
 * store's start and counted. A turn with no session digest reached nothing, and with no such turn
 * nothing is read.
 */
export function readReachedItems(
  store: KnowledgeStoreStorage,
  turns: readonly QueuedAgentMemoryTurn[],
): ReachedItems {
  const bySession = new Map<string, { turn: QueuedAgentMemoryTurn; reached: Set<string> }[]>();
  const reached = new Map<string, Set<string>>();
  let fromStart = 0;
  let after = Infinity;
  for (const turn of turns) {
    const session = turn.knowledgeSessionDigest ?? null;
    if (session === null) continue;
    const items = new Set<string>();
    reached.set(turn.contextEventId, items);
    bySession.set(session, [...(bySession.get(session) ?? []), { turn, reached: items }]);
    const seq = turn.knowledgeSeqAtPrompt ?? null;
    if (seq === null) fromStart += 1;
    after = Math.min(after, seq ?? 0);
  }
  if (bySession.size === 0) return { byTurn: reached, fromStart };
  for (let afterSeq = after; ;) {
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
      const waiting =
        typeof payload.sessionDigest === "string"
          ? bySession.get(payload.sessionDigest)
          : undefined;
      if (waiting === undefined || !Array.isArray(payload.loadedMemory)) continue;
      const at = typeof payload.occurredAt === "string" ? Date.parse(payload.occurredAt) : NaN;
      for (const { turn, reached: items } of waiting) {
        if (!(at >= Date.parse(turn.startedAt) && at <= Date.parse(turn.enqueuedAt))) continue;
        for (const load of payload.loadedMemory as { itemId?: unknown; form?: unknown }[])
          if (typeof load.itemId === "string" && load.form === "text") items.add(load.itemId);
      }
    }
    if (page.length < PAGE) return { byTurn: reached, fromStart };
    afterSeq = page.at(-1)!.seq;
  }
}

/** Records what followed in `turn` for every entry its session received the text of. */
export async function recordTurnEffects(input: {
  store: KnowledgeStoreStorage;
  turn: QueuedAgentMemoryTurn;
  read: AgentMemoryTurnRead;
  /** What `readReachedItems` found for this turn. */
  reached: ReadonlySet<string>;
  /** Whether the work a reached entry is about was found wanting by the time the turn ended. */
  corrected: (stored: StoredAgentMemory) => boolean;
  now: Date;
}): Promise<number> {
  const { reached } = input;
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
        corrected: input.corrected(stored),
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

/** The work an entry is about. A review's reason names it as evidence only, never as an anchor. */
const planItemsOf = ({ entry }: StoredAgentMemory): string[] =>
  [...entry.anchors, ...entry.source.evidence].flatMap((named) =>
    named.kind === "plan_item" ? [named.itemId] : [],
  );

/**
 * For one settled turn: its effect records. Whether a revert put a result to rest is decided
 * from the base branch's state, by `scanRevertedResults`, never from one turn's commits. A reached
 * entry counts as corrected when its agent holds `feedback` on the same work, written after the
 * entry and before the turn ended: why a review sent it back (ADR-0885, ADR-0895).
 */
export async function settleTurnEffects(input: {
  store: KnowledgeStoreStorage;
  turn: QueuedAgentMemoryTurn;
  read: AgentMemoryTurnRead;
  /** What `readReachedItems` found for this turn. */
  reached: ReadonlySet<string>;
  now: Date;
}): Promise<void> {
  const feedback = (await readAgentMemory(input.store, input.turn.agentId)).entries.filter(
    (stored) =>
      stored.entry.kind === "feedback" &&
      agentMemoryWrittenAt(stored.entry) <= input.turn.enqueuedAt,
  );
  const corrected = (stored: StoredAgentMemory) => {
    const items = new Set(planItemsOf(stored));
    return feedback.some(
      (given) =>
        given.itemId !== stored.itemId &&
        agentMemoryWrittenAt(given.entry) >= agentMemoryWrittenAt(stored.entry) &&
        planItemsOf(given).some((itemId) => items.has(itemId)),
    );
  };
  await recordTurnEffects({ ...input, corrected });
}
