import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import type { EventEnvelope } from "@lervo/schemas";

const PAGE = 500;

/** The store event a projection has read to; `seq` 0 and no hash before the first. */
export interface StorePlace {
  readonly seq: number;
  readonly eventHash: string | null;
}

/**
 * Gives `take` each store event of `types` after `from`, in sequence order and bounded pages, and
 * answers the place of the last one, `from` itself when there are none. `null`, with nothing taken,
 * when the store no longer holds the event `from` names with its hash: the history read up to
 * `from` is then gone, and a projection reads from the start again. `from` must be an event of
 * `types`.
 *
 * A read inside a transaction folds its appends, and a rollback removes them. A later write can then
 * append an event with the lost one's content, and so its content-derived ID, at its sequence, after
 * a different event in the place of another lost one; only the hash, which chains that different
 * event, tells them apart (Orin, #1392). The first page starts at the event `from` names, so the
 * check costs no query of its own.
 */
export function eventsSince(
  storage: KnowledgeStoreStorage,
  types: readonly string[],
  from: StorePlace,
  take: (event: EventEnvelope) => void,
): StorePlace | null {
  const list = (afterSeq: number) => storage.events.list({ afterSeq, limit: PAGE, types });
  let page = list(Math.max(from.seq - 1, 0));
  let full = page.length === PAGE;
  if (from.seq > 0) {
    const last = page.shift();
    if (last?.seq !== from.seq || last.eventHash !== from.eventHash) return null;
  }
  let place = from;
  for (;;) {
    for (const event of page) {
      take(event);
      place = { seq: event.seq, eventHash: event.eventHash };
    }
    if (!full) return place;
    page = list(place.seq);
    full = page.length === PAGE;
  }
}
