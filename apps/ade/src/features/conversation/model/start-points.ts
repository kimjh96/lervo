// Where a joined agent's words go on from when its session starts in an open conversation.
import { rowsBegun } from "./live-append";
import { useRoomStore } from "./room-store";
import { useConversationStore } from "./store";
import type { ConversationWindow } from "./window";

/** The later of `atMs` and when the newest item of `windows` was said; undefined with neither. */
function latest(
  windows: readonly ConversationWindow[],
  atMs: number | undefined,
): number | undefined {
  const times = windows.flatMap(({ items }) => items.map(({ createdAtMs }) => createdAtMs));
  if (atMs !== undefined) times.push(atMs);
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
    const { members } = useRoomStore.getState();
    const lanes = Object.values(members).map(({ window }) => window);
    const point = latest([useConversationStore.getState().window, ...lanes], this.connectedAtMs);
    if (point !== undefined) for (const sessionId of sessionIds) this.points.set(sessionId, point);
  }

  /**
   * Takes `window`, the lane of a session known not to run at `atMs`, as what its next start goes
   * on from.
   */
  rest(sessionId: string, window: ConversationWindow | undefined, atMs: number): void {
    const point = window && latest([window], atMs);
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

  /** The rows a page brought to the session's lane that were said since its point, which it ends. */
  take(sessionId: string, before: ConversationWindow, after: ConversationWindow): string[] {
    const point = this.points.get(sessionId);
    this.points.delete(sessionId);
    if (point === undefined) return [];
    const since = after.items.filter(({ createdAtMs }) => createdAtMs > point);
    return rowsBegun(
      before,
      after,
      since.map(({ itemId }) => itemId),
    );
  }
}
