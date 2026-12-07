import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  measureKnowledgeUse,
  type KnowledgeUseAcknowledgement,
  type KnowledgeUseCount,
  type KnowledgeUseDelivery,
} from "@lervo/repository-knowledge";

import { readAgentMemory } from "./agent-memory-store.js";

/**
 * How agent memory is used (ADR-0693 decision 4), measured as owner rules are: an entry's text
 * loaded in a session, and used only when that session's acknowledgement names it. Subject lines
 * alone carry no entry, so they are counted apart as `shown`. Reported per agent and per subject.
 */
export interface AgentMemoryUse {
  /** By the agent whose entries they are. */
  byAgent: Record<string, KnowledgeUseCount & { shown: number }>;
  /** Keyed `<agent>/<subject>`. */
  bySubject: Record<string, KnowledgeUseCount & { shown: number }>;
  /**
   * Entry texts by the agent whose session received them, which differs from `byAgent` for an
   * entry handed over or promoted to another agent; a delivery without an agent is left out.
   */
  byReceiver: Record<string, KnowledgeUseCount>;
}

const PAGE = 500;

function ids(payload: Record<string, unknown>, field: string): string[] {
  const value = payload[field];
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}

function loads(payload: Record<string, unknown>, form: "subject" | "text"): string[] {
  const value = payload.loadedMemory;
  if (!Array.isArray(value)) return [];
  return value.flatMap((load: unknown) => {
    const item = load as { itemId?: unknown; form?: unknown } | null;
    return typeof item?.itemId === "string" && item.form === form ? [item.itemId] : [];
  });
}

/** Whether an event's `occurredAt` lies in the window; one without a time does not. */
function within(occurredAt: unknown, window: { since: string; until: string }): boolean {
  return typeof occurredAt === "string" && occurredAt >= window.since && occurredAt < window.until;
}

/**
 * `window` keeps deliveries and acknowledgements that occurred in `[since, until)`, so the report
 * measures the weeks it names; without it, all of them count.
 */
export async function measureAgentMemoryUse(
  storage: KnowledgeStoreStorage,
  window: { readonly since: string; readonly until: string } | null = null,
): Promise<AgentMemoryUse> {
  const deliveries: (KnowledgeUseDelivery & { agentId: string | null })[] = [];
  const acknowledgements: KnowledgeUseAcknowledgement[] = [];
  const shown = new Map<string, Set<string>>();
  for (let afterSeq = 0; ;) {
    const page = storage.events.list({
      afterSeq,
      limit: PAGE,
      types: ["knowledge.delivery.recorded", "knowledge.delivery.acknowledged"],
    });
    for (const event of page) {
      const payload = event.payload as Record<string, unknown>;
      if (typeof payload.sessionDigest !== "string") continue;
      if (window !== null && !within(payload.occurredAt, window)) continue;
      if (event.type === "knowledge.delivery.recorded") {
        deliveries.push({
          sessionDigest: payload.sessionDigest,
          adapter: typeof payload.adapter === "string" ? payload.adapter : "unknown",
          agentId: typeof payload.agentId === "string" ? payload.agentId : null,
          loadedRuleIds: loads(payload, "text"),
        });
        for (const itemId of loads(payload, "subject")) {
          const sessions = shown.get(itemId) ?? new Set<string>();
          sessions.add(payload.sessionDigest);
          shown.set(itemId, sessions);
        }
      } else if (Array.isArray(payload.appliedMemoryIds))
        // Only an acknowledgement that names memory says which memory was used; one naming rules
        // alone leaves the session's memory unacknowledged, never "used none" (invariant 3).
        acknowledgements.push({
          sessionDigest: payload.sessionDigest,
          appliedRuleIds: ids(payload, "appliedMemoryIds"),
        });
    }
    if (page.length < PAGE) break;
    afterSeq = page.at(-1)!.seq;
  }
  const measured = measureKnowledgeUse({ deliveries, acknowledgements });
  const entries = new Map(
    (await readAgentMemory(storage, null)).entries.map((stored) => [stored.itemId, stored.entry]),
  );
  const received = new Map<string, KnowledgeUseDelivery[]>();
  for (const { agentId, ...delivery } of deliveries) {
    if (agentId === null) continue;
    const own = received.get(agentId) ?? [];
    own.push({
      ...delivery,
      loadedRuleIds: delivery.loadedRuleIds.filter((id) => entries.has(id)),
    });
    received.set(agentId, own);
  }
  // A session belongs to one agent, so each agent's own measurement counts only its sessions.
  const byReceiver = Object.fromEntries(
    [...received].map(([agentId, own]) => [
      agentId,
      measureKnowledgeUse({ deliveries: own, acknowledgements }).repository,
    ]),
  );
  const byAgent: AgentMemoryUse["byAgent"] = {};
  const bySubject: AgentMemoryUse["bySubject"] = {};
  const add = (
    target: Record<string, KnowledgeUseCount & { shown: number }>,
    key: string,
    count: KnowledgeUseCount | undefined,
    sessions: number,
  ) => {
    const sum = target[key] ?? {
      loaded: 0,
      used: 0,
      usedShare: null,
      loadedUnacknowledged: 0,
      shown: 0,
    };
    sum.loaded += count?.loaded ?? 0;
    sum.used += count?.used ?? 0;
    sum.loadedUnacknowledged += count?.loadedUnacknowledged ?? 0;
    sum.shown += sessions;
    sum.usedShare = sum.loaded === 0 ? null : sum.used / sum.loaded;
    target[key] = sum;
  };
  for (const itemId of new Set([...Object.keys(measured.byRule), ...shown.keys()])) {
    const entry = entries.get(itemId);
    if (entry === undefined) continue;
    const count = measured.byRule[itemId];
    const sessions = shown.get(itemId)?.size ?? 0;
    add(byAgent, entry.agentId, count, sessions);
    add(bySubject, `${entry.agentId}/${entry.subject}`, count, sessions);
  }
  return { byAgent, bySubject, byReceiver };
}
