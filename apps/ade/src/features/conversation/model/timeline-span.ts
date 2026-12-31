// Which stretch of time a conversation of several sessions can show whole, and whose page extends it.
import type { ConversationItem } from "@lervo/session-host-contract";

import type { ConversationWindow } from "./window";

/** What one session of the conversation holds: the lead's, or a joined agent's. */
export interface SessionRead {
  readonly window: Pick<ConversationWindow, "items" | "hasEarlier" | "hasLater" | "heldUntil">;
}

/**
 * The times between which every session of the conversation is read, both included. Past either end
 * at least one session has items that are not read, so rows shown there would leave its words out
 * with nothing said (pli_91375aeb).
 */
export interface TimelineSpan {
  readonly from: number;
  readonly to: number;
}

const firstAt = ({ window }: SessionRead): number => window.items[0]?.createdAtMs ?? Infinity;
const lastAt = ({ window }: SessionRead): number =>
  Math.max(window.items.at(-1)?.createdAtMs ?? -Infinity, window.heldUntil ?? -Infinity);

/** The session that keeps the conversation from showing more before its start, or undefined at it. */
export function earlierEdge<Read extends SessionRead>(sessions: readonly Read[]): Read | undefined {
  return sessions
    .filter(({ window }) => window.hasEarlier && window.items.length > 0)
    .reduce<Read | undefined>(
      (edge, read) => (edge === undefined || firstAt(read) > firstAt(edge) ? read : edge),
      undefined,
    );
}

/** The session that keeps the conversation from showing more after its end, or undefined at it. */
export function laterEdge<Read extends SessionRead>(sessions: readonly Read[]): Read | undefined {
  return sessions
    .filter(({ window }) => window.hasLater && window.items.length > 0)
    .reduce<Read | undefined>(
      (edge, read) => (edge === undefined || lastAt(read) < lastAt(edge) ? read : edge),
      undefined,
    );
}

/**
 * A session that ends before another one's first item leaves no time that both hold, as while a jump
 * to the newest pages has read one and not the other, or could not. The conversation then shows the
 * later side, where the jump goes, instead of nothing; that session still says it has more later.
 */
export function timelineSpan(sessions: readonly SessionRead[]): TimelineSpan {
  const earlier = earlierEdge(sessions);
  const from = earlier === undefined ? -Infinity : firstAt(earlier);
  const later = laterEdge(sessions.filter((read) => lastAt(read) >= from));
  return { from, to: later === undefined ? Infinity : lastAt(later) };
}

/** When the first item the conversation shows was said, or Infinity while it shows none. */
export function shownFrom(sessions: readonly SessionRead[]): number {
  const span = timelineSpan(sessions);
  return sessions
    .map(({ window: { items } }) => items[placesIn(items, span)[0]]?.createdAtMs ?? Infinity)
    .reduce((first, at) => Math.min(first, at), Infinity);
}

/**
 * The places of a session's items the span takes in, as `slice` takes them. A session keeps its own
 * order, whatever its items' times say, so the items between the first and the last in the span are
 * in it.
 */
export function placesIn(
  items: readonly ConversationItem[],
  { from, to }: TimelineSpan,
): readonly [start: number, end: number] {
  const start = items.findIndex(({ createdAtMs }) => createdAtMs >= from);
  const end = items.findLastIndex(({ createdAtMs }) => createdAtMs <= to) + 1;
  return start === -1 || end <= start ? [items.length, items.length] : [start, end];
}
