// What the agent memory report reads for its delivery and store targets (ADR-0726, "Agent memory
// performance"): the window's delivery measures, live memory at each week's end replayed from the
// store's versions, and the growth notices told in the window.
import { readEffectNotices } from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  parseAgentMemoryEntry,
  serializeAgentMemoryEntry,
  type AgentMemoryDeliveryMeasure,
  type AgentMemoryEntry,
  type AgentMemoryStoreSize,
} from "@lervo/repository-knowledge";

import { live } from "./agent-memory-growth.js";
import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";

const PAGE = 500;

const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;

/** The window's deliveries with what each recorded of memory's size and selection time. */
export function readAgentMemoryDeliveryMeasures(
  storage: KnowledgeStoreStorage,
  window: { readonly since: string; readonly until: string },
): AgentMemoryDeliveryMeasure[] {
  const measures: AgentMemoryDeliveryMeasure[] = [];
  for (let afterSeq = 0; ;) {
    const page = storage.events.list({
      afterSeq,
      limit: PAGE,
      types: ["knowledge.delivery.recorded"],
    });
    for (const { payload } of page) {
      const delivery = payload as {
        occurredAt?: unknown;
        trigger?: unknown;
        sessionDigest?: unknown;
        turnDigest?: unknown;
        memoryCharacters?: unknown;
        memorySelection?: { wallMicroseconds?: unknown; cpuMicroseconds?: unknown };
      };
      const { occurredAt, trigger } = delivery;
      if (typeof occurredAt !== "string" || typeof trigger !== "string") continue;
      if (occurredAt < window.since || occurredAt >= window.until) continue;
      const wall = count(delivery.memorySelection?.wallMicroseconds);
      const cpu = count(delivery.memorySelection?.cpuMicroseconds);
      measures.push({
        trigger,
        hook: `${String(delivery.sessionDigest)}\0${String(delivery.turnDigest)}`,
        occurredAt,
        memoryCharacters: count(delivery.memoryCharacters),
        memorySelection:
          wall === null || cpu === null ? null : { wallMicroseconds: wall, cpuMicroseconds: cpu },
      });
    }
    if (page.length < PAGE) return measures;
    afterSeq = page.at(-1)!.seq;
  }
}

/**
 * Live agent memory at each instant, oldest first: the store's versions dated before it, replayed
 * in version order, with each entry's bytes as stored. Content the store cannot read counts as
 * none.
 */
export async function readAgentMemoryStoreSizes(
  storage: KnowledgeStoreStorage,
  instants: readonly string[],
): Promise<AgentMemoryStoreSize[]> {
  const versions = [...readKnowledgeStore(storage).versions].sort(
    (left, right) => left.version - right.version,
  );
  const contents = new Map<string, Promise<AgentMemoryEntry | null>>();
  const entryOf = (hash: string) => {
    if (!contents.has(hash))
      contents.set(
        hash,
        readKnowledgeContent(storage, hash).then(parseAgentMemoryEntry, () => null),
      );
    return contents.get(hash)!;
  };
  const sizes: AgentMemoryStoreSize[] = [];
  for (const at of [...instants].sort()) {
    // A memory version is dated when its entry was said, which a later version can precede, so
    // each instant replays every version dated before it rather than a prefix of the ledger.
    const items = new Map<string, string>();
    for (const { publishedAt, itemChanges } of versions) {
      if (publishedAt >= at) continue;
      for (const change of itemChanges) {
        if (change.kind !== "agent_memory") continue;
        if (change.contentHash === null) items.delete(change.itemId);
        else items.set(change.itemId, change.contentHash);
      }
    }
    const byAgent: Record<string, { entries: number; bytes: number }> = {};
    for (const hash of items.values()) {
      const entry = await entryOf(hash);
      if (entry === null || !live(entry)) continue;
      const agent = (byAgent[entry.agentId] ??= { entries: 0, bytes: 0 });
      agent.entries += 1;
      agent.bytes += serializeAgentMemoryEntry(entry).byteLength;
    }
    const agents = Object.values(byAgent);
    sizes.push({
      at,
      entries: agents.reduce((sum, agent) => sum + agent.entries, 0),
      bytes: agents.reduce((sum, agent) => sum + agent.bytes, 0),
      byAgent,
    });
  }
  return sizes;
}

/** The growth notices (`agent_memory_growing`) the repository's journal holds in the window. */
export async function countAgentMemoryGrowthNotices(
  root: string,
  window: { readonly since: string; readonly until: string },
): Promise<number> {
  return (await readEffectNotices(root)).filter(
    (notice) =>
      notice.effect === "agent_memory_growing" &&
      notice.occurredAt >= window.since &&
      notice.occurredAt < window.until,
  ).length;
}
