import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import { AGENT_MEMORY_STATE_BYTES, AGENT_MEMORY_STATE_ROOT } from "./agent-memory-git.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";

/**
 * When each entry's text last reached a session, folded from the store's delivery events (ADR-0951).
 * Each read goes on where the last one stopped, and the first starts at the store's newest event, so
 * the cost follows what was delivered since, never the store's history. A record that is missing or
 * does not read starts again there: it only orders work, and an entry it does not name keeps the
 * order of the time it was written.
 */
const STATE_FILE = "reached.json";
const PAGE = 500;

interface ReachedState {
  afterSeq: number;
  /** By item ID. */
  at: Record<string, string>;
}

/** The entries whose text, not only a subject line, a `knowledge.delivery.recorded` carried. */
export function textLoads(payload: Record<string, unknown>): string[] {
  const loads = payload.loadedMemory;
  if (!Array.isArray(loads)) return [];
  return loads.flatMap((load: unknown) => {
    const item = load as { itemId?: unknown; form?: unknown } | null;
    return typeof item?.itemId === "string" && item.form === "text" ? [item.itemId] : [];
  });
}

/** The kept record, or null when there is none that reads. */
async function readState(root: string): Promise<ReachedState | null> {
  const value = (await readPrivate(
    root,
    AGENT_MEMORY_STATE_ROOT,
    STATE_FILE,
    AGENT_MEMORY_STATE_BYTES,
  )) as { schemaVersion?: unknown; afterSeq?: unknown; at?: unknown } | null;
  if (
    value?.schemaVersion === 1 &&
    Number.isSafeInteger(value.afterSeq) &&
    typeof value.at === "object" &&
    value.at !== null &&
    Object.values(value.at).every((at) => typeof at === "string")
  )
    return { afterSeq: value.afterSeq as number, at: value.at as Record<string, string> };
  return null;
}

/** Takes in the deliveries since the last read, and keeps only the entries in `current`. */
export async function readLastReached(
  root: string,
  store: KnowledgeStoreStorage,
  current: ReadonlySet<string>,
): Promise<ReadonlyMap<string, string>> {
  const kept = await readState(root);
  let afterSeq = kept?.afterSeq ?? store.events.latestSeq?.() ?? store.events.latest()?.seq ?? 0;
  const before = Object.entries(kept?.at ?? {});
  const reached = new Map(before.filter(([itemId]) => current.has(itemId)));
  const dropped = reached.size < before.length;
  for (;;) {
    const page = store.events.list({
      afterSeq,
      limit: PAGE,
      types: ["knowledge.delivery.recorded"],
    });
    for (const event of page) {
      const payload = event.payload as Record<string, unknown>;
      const at = payload.occurredAt;
      if (typeof at !== "string") continue;
      for (const itemId of textLoads(payload)) if (current.has(itemId)) reached.set(itemId, at);
    }
    if (page.length > 0) afterSeq = page.at(-1)!.seq;
    if (page.length < PAGE) break;
  }
  if (kept !== null && kept.afterSeq === afterSeq && !dropped) return reached;
  await writePrivate(
    root,
    AGENT_MEMORY_STATE_ROOT,
    STATE_FILE,
    {
      schemaVersion: 1,
      afterSeq,
      at: Object.fromEntries(reached),
    },
    AGENT_MEMORY_STATE_BYTES,
  );
  return reached;
}
