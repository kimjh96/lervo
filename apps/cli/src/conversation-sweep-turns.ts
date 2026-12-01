// When each hosted session's last turn ended, for the sweep's quiet periods (ADR-0695, "Every
// session is idle"). Hosted turns are recorded in unmanaged runs, so only the payload's
// `providerSessionDigest` tells sessions apart. One sweep reads each repository's
// `terminal.turn.observed` once, newest first through the type index, and stops at events older
// than the window: a session with none inside it has been quiet longer than the longest wait.
import type { EventEnvelope } from "@lervo/schemas";
import type { EventStore } from "@lervo/storage-contract";

/** How far back the sweep reads, a day past the longest quiet period (7 days). */
export const TURN_WINDOW_MS = 8 * 24 * 60 * 60 * 1000;
/** Events in one newest-first page. */
const PAGE = 500;
/** Pages one sweep reads at most per repository, so a busy history never holds it up. */
const MAXIMUM_PAGES = 40;

type TurnEvents = Pick<EventStore, "list" | "listNewestFirst">;

/** The newest turn of each session digest the sweep read, and whether it read the whole window. */
export interface LastTurns {
  last: Map<string, number>;
  /**
   * False when the page bound stopped the read before the window's start. A digest it did not
   * reach may have had a turn the read never saw.
   */
  complete: boolean;
}

/**
 * Pages of `terminal.turn.observed`, newest first, falling back to forward pages when needed.
 * Answers false when it stopped at the page bound with more to read.
 */
function* newestFirst(events: TurnEvents): Generator<EventEnvelope[], boolean> {
  const types = ["terminal.turn.observed"];
  if (events.listNewestFirst !== undefined) {
    let beforeSeq: number | undefined;
    for (let page = 0; page < MAXIMUM_PAGES; page++) {
      const found = events.listNewestFirst({
        types,
        limit: PAGE,
        ...(beforeSeq === undefined ? {} : { beforeSeq }),
      });
      if (found.length === 0) return true;
      yield found;
      if (found.length < PAGE) return true;
      beforeSeq = found.at(-1)!.seq;
    }
    return false;
  }
  // A store without the newest-first read pages forward through the whole history once.
  const all: EventEnvelope[] = [];
  let afterSeq = 0;
  for (;;) {
    const found = events.list({ types, afterSeq, limit: PAGE });
    all.push(...found);
    if (found.length < PAGE) break;
    afterSeq = found.at(-1)!.seq;
  }
  yield all.reverse();
  return true;
}

/**
 * The newest `occurredAt` of each session digest's turns within the window before `now`, in
 * epoch milliseconds. A digest absent from `last` has had no turn in the window, when the read
 * is `complete`.
 */
export function lastTurnsByDigest(events: TurnEvents, now: number): LastTurns {
  const from = now - TURN_WINDOW_MS;
  const last = new Map<string, number>();
  const pages = newestFirst(events);
  for (;;) {
    const next = pages.next();
    if (next.done === true) return { last, complete: next.value };
    for (const event of next.value) {
      const at = Date.parse(event.occurredAt);
      if (!Number.isFinite(at)) continue;
      // Newest first: everything after the first old event is older still.
      if (at < from) return { last, complete: true };
      const digest = (event.payload as Record<string, unknown>).providerSessionDigest;
      if (typeof digest !== "string") continue;
      if ((last.get(digest) ?? 0) < at) last.set(digest, at);
    }
  }
}

/**
 * When a conversation's last turn ended: the newest turn of any of its sessions in the window.
 * With none, its newest launch's `listedAt` when that falls inside the window, so a conversation
 * that has not run a turn yet is not taken for an old one; otherwise a time at the window's start,
 * so it counts as quieter than the longest wait. When the read stopped short and found no turn of
 * the conversation, a turn it never reached may be recent, so the conversation counts as just
 * used and waits; the sweep never takes an unread history for a quiet one.
 */
export function lastTurnEndedAt(
  turns: LastTurns,
  digests: readonly string[],
  listedAt: string | null,
  now: number,
): string {
  let newest: number | null = null;
  for (const digest of digests) {
    const at = turns.last.get(digest);
    if (at !== undefined && (newest === null || at > newest)) newest = at;
  }
  if (newest === null && !turns.complete) newest = now;
  if (newest === null && listedAt !== null) {
    const listed = Date.parse(listedAt);
    if (Number.isFinite(listed) && listed > now - TURN_WINDOW_MS) newest = listed;
  }
  return new Date(newest ?? now - TURN_WINDOW_MS).toISOString();
}
