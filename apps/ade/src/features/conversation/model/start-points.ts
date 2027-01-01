// Where a joined agent's words go on from when its session starts in an open conversation.
import { rowsBegun } from "./live-append";
import { useRoomStore } from "./room-store";
import { useConversationStore } from "./store";
import type { ConversationWindow } from "./window";

/** When the newest item the open conversation holds was said, in any of its sessions. */
export function newestShownAt(): number | undefined {
  const lanes = Object.values(useRoomStore.getState().members).map(({ window }) => window);
  return newestAt([useConversationStore.getState().window, ...lanes]);
}

/** The later of two times, of which either may be unknown. */
function later(one: number | undefined, other: number | undefined): number | undefined {
  if (one === undefined || other === undefined) return one ?? other;
  return Math.max(one, other);
}

/** When the newest item of `windows` was said, or undefined when they hold none. */
function newestAt(windows: readonly ConversationWindow[]): number | undefined {
  const times = windows.flatMap(({ items }) => items.map(({ createdAtMs }) => createdAtMs));
  return times.length === 0 ? undefined : times.reduce((newest, at) => Math.max(newest, at));
}

/**
 * Keeps, for each joined session about to start, until when what it said is its history: the
 * newest item before its start, or later, the moment the connection came or the session was known
 * not to run. Without that moment, an agent that joined while the connection was gone brought all
 * its words again as arrivals, and so did a last item whose rebuilt copy has a later time.
 * The words that begin a start land with the page its attach reads, not as live items, so they
 * showed without an arrival: one took 422 px in one frame (pli_a08152fd). Time tells them from
 * history and not their IDs, since a start may give a later item's ID to an earlier one. Limit: new
 * words that take the ID of a row the lane shows change that row in place and do not arrive.
 */
export class StartPoints {
  private readonly points = new Map<string, number>();
  /** When this connection came, once one came while the conversation showed. */
  private connectedAtMs: number | undefined;

  /** Takes what the conversation shows now as what `sessionIds`, which join it, go on from. */
  join(sessionIds: readonly string[]): void {
    const point = later(newestShownAt(), this.connectedAtMs);
    if (point !== undefined) for (const sessionId of sessionIds) this.points.set(sessionId, point);
  }

  /**
   * Takes `window`, the lane of a session known not to run at `atMs`, as what its next start goes
   * on from.
   */
  rest(sessionId: string, window: ConversationWindow | undefined, atMs: number): void {
    const point = window && later(newestAt([window]), atMs);
    if (point !== undefined) this.points.set(sessionId, point);
  }

  /** Forgets every point, since the connection changed at `atMs`: a new one restores. */
  connection(atMs: number): void {
    this.points.clear();
    this.connectedAtMs = atMs;
  }

  /** Forgets the session's point. */
  forget(sessionId: string): void {
    this.points.delete(sessionId);
  }

  /** The items of `window` said since the session's point, or none when it has no point. */
  since(sessionId: string, window: ConversationWindow): string[] {
    const point = this.points.get(sessionId);
    if (point === undefined) return [];
    return window.items
      .filter(({ createdAtMs }) => createdAtMs > point)
      .map(({ itemId }) => itemId);
  }

  /** The rows a page brought to the session's lane that were said since its point, which it ends. */
  take(sessionId: string, before: ConversationWindow, after: ConversationWindow): string[] {
    const said = this.since(sessionId, after);
    this.points.delete(sessionId);
    return rowsBegun(before, after, said);
  }
}
