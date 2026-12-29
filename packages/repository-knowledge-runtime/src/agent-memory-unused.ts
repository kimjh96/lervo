import { recordEffectNotice } from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { agentMemoryRemarked, type AgentMemoryEntry } from "@lervo/repository-knowledge";

import { AGENT_MEMORY_STATE_BYTES, AGENT_MEMORY_STATE_ROOT } from "./agent-memory-git.js";
import { textLoads } from "./agent-memory-reached.js";
import { AgentMemoryError, readAgentMemory, recordAgentMemory } from "./agent-memory-store.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";

/**
 * ADR-0726 decision 4: an entry whose text reached 10 separate sessions, none of which
 * acknowledged it with `--applied-memory`, goes to rest. Counted from the store's delivery and
 * acknowledgement events since the entry's current version, read where the last scan stopped, so
 * the state holds at most 10 short session keys per live entry. Age alone retires nothing, and its
 * agent wakes it by recording the subject again.
 */
export const AGENT_MEMORY_UNUSED_SESSIONS = 10;
const STATE_FILE = "unused.json";
const PAGE = 500;
/** A session digest's first characters tell sessions apart within one entry's count. */
const SESSION_KEY = 16;

interface Tracked {
  /** The `recordedAt` of the version counted; a new version starts again. */
  since: string;
  sessions: string[];
  acknowledged: boolean;
}

interface UnusedState {
  afterSeq: number;
  items: Record<string, Tracked>;
  /** Notices not yet written; each is tried again by the next scan. */
  pendingNotices: Notice[];
}

type Notice = Parameters<typeof recordEffectNotice>[1];

async function readState(root: string): Promise<UnusedState> {
  const state = (await readPrivate(
    root,
    AGENT_MEMORY_STATE_ROOT,
    STATE_FILE,
    AGENT_MEMORY_STATE_BYTES,
  )) as {
    afterSeq?: unknown;
    items?: unknown;
    pendingNotices?: unknown;
  } | null;
  return {
    afterSeq: typeof state?.afterSeq === "number" ? state.afterSeq : 0,
    items:
      typeof state?.items === "object" && state.items !== null
        ? (state.items as Record<string, Tracked>)
        : {},
    pendingNotices: Array.isArray(state?.pendingNotices) ? (state.pendingNotices as Notice[]) : [],
  };
}

/** How many sessions each entry's text reached, as the last scan counted, and whether one used it. */
export async function readMemoryUse(root: string) {
  const { items } = await readState(root);
  return (itemId: string) => {
    const item = items[itemId];
    return item === undefined
      ? undefined
      : { sessions: item.sessions.length, acknowledged: item.acknowledged };
  };
}

/** Whether an entry's text is still delivered, so its use can be counted. */
function counted(entry: AgentMemoryEntry): boolean {
  return (
    (entry.dormant ?? null) === null &&
    (entry.heldAgainstCanon ?? null) === null &&
    entry.kind !== "commitment"
  );
}

/** Folds the events after `state.afterSeq` into each tracked entry's count. */
function fold(storage: KnowledgeStoreStorage, state: UnusedState): void {
  for (;;) {
    const page = storage.events.list({
      afterSeq: state.afterSeq,
      limit: PAGE,
      types: ["knowledge.delivery.recorded", "knowledge.delivery.acknowledged"],
    });
    for (const event of page) {
      const payload = event.payload as Record<string, unknown>;
      const at = typeof payload.occurredAt === "string" ? payload.occurredAt : "";
      const session =
        typeof payload.sessionDigest === "string"
          ? payload.sessionDigest.slice(-SESSION_KEY)
          : null;
      const delivered = event.type === "knowledge.delivery.recorded";
      const ids = delivered
        ? textLoads(payload)
        : Array.isArray(payload.appliedMemoryIds)
          ? payload.appliedMemoryIds.filter((id): id is string => typeof id === "string")
          : [];
      for (const itemId of ids) {
        const tracked = state.items[itemId];
        // Only what reached the current version counts toward it.
        if (tracked === undefined || session === null || at < tracked.since) continue;
        if (!delivered) tracked.acknowledged = true;
        else if (
          !tracked.sessions.includes(session) &&
          tracked.sessions.length < AGENT_MEMORY_UNUSED_SESSIONS
        )
          tracked.sessions.push(session);
      }
    }
    if (page.length === 0) return;
    state.afterSeq = page.at(-1)!.seq;
    if (page.length < PAGE) return;
  }
}

/** Rests every delivered entry whose text 10 sessions received and none acknowledged. */
export async function scanUnusedMemory(input: {
  store: KnowledgeStoreStorage;
  root: string;
  now: Date;
}): Promise<{ dormant: number }> {
  const state = await readState(input.root);
  const earlier = state.pendingNotices;
  state.pendingNotices = [];
  for (const told of earlier)
    await recordEffectNotice(input.root, told).catch(() => state.pendingNotices.push(told));
  const live = (await readAgentMemory(input.store, null)).entries.filter((stored) =>
    counted(stored.entry),
  );
  // A new version, or an entry that left delivery, starts again or leaves the count.
  const items: Record<string, Tracked> = {};
  for (const stored of live) {
    const tracked = state.items[stored.itemId];
    items[stored.itemId] =
      tracked?.since === stored.entry.recordedAt
        ? tracked
        : { since: stored.entry.recordedAt, sessions: [], acknowledged: false };
  }
  state.items = items;
  fold(input.store, state);
  const at = input.now.toISOString();
  let dormant = 0;
  for (const stored of live) {
    const tracked = state.items[stored.itemId]!;
    if (tracked.acknowledged || tracked.sessions.length < AGENT_MEMORY_UNUSED_SESSIONS) continue;
    try {
      await recordAgentMemory(input.store, {
        entry: agentMemoryRemarked(
          stored.entry,
          { dormant: { reason: "unused", sessions: tracked.sessions.length, at } },
          at,
        ),
        checkEvidence: async () => ({ verdict: "verified" }),
        expectedContentHash: stored.contentHash,
      });
    } catch (error) {
      // A version written meanwhile is counted on its own from the next scan.
      if (error instanceof AgentMemoryError) continue;
      throw error;
    }
    delete state.items[stored.itemId];
    dormant += 1;
    const told: Notice = {
      noticeId: `agent_memory_dormant:${stored.itemId}:unused:${stored.entry.recordedAt}`,
      occurredAt: at,
      effect: "agent_memory_dormant",
      targets: [stored.itemId],
      reason: `The text of "${stored.entry.subject}" reached ${tracked.sessions.length} sessions and none acknowledged it, so it is no longer delivered`,
      crossCheck: { reviewers: ["delivery and acknowledgement events"], verdict: "agreed" },
      undo: `its agent records "${stored.entry.subject}" again`,
    };
    await recordEffectNotice(input.root, told).catch(() => state.pendingNotices.push(told));
  }
  await writePrivate(
    input.root,
    AGENT_MEMORY_STATE_ROOT,
    STATE_FILE,
    {
      schemaVersion: 1,
      afterSeq: state.afterSeq,
      items: state.items,
      pendingNotices: state.pendingNotices,
      at,
    },
    AGENT_MEMORY_STATE_BYTES,
  );
  return { dormant };
}
