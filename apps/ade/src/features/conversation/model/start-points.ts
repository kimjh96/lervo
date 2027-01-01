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

/** When the newest item of `windows` was said, or undefined when they hold none. */
function newestAt(windows: readonly ConversationWindow[]): number | undefined {
  const times = windows.flatMap(({ items }) => items.map(({ createdAtMs }) => createdAtMs));
  return times.length === 0 ? undefined : times.reduce((newest, at) => Math.max(newest, at));
}

/**
 * Keeps, for each joined session about to start, when the newest item before its start was said.
 * The words that begin a start land with the page its attach reads, not as live items, so they
 * showed without an arrival: one took 422 px in one frame (pli_a08152fd). Time tells them from
 * history and not their IDs, since a start may give a later item's ID to an earlier one.
 */
export class StartPoints {
  private readonly points = new Map<string, number>();

  /** Takes what the conversation shows now as what `sessionIds`, which join it, go on from. */
  join(sessionIds: readonly string[]): void {
    const point = newestShownAt();
    if (point !== undefined) for (const sessionId of sessionIds) this.points.set(sessionId, point);
  }

  /** Takes `window`, the lane of a session that does not run, as what its next start goes on from. */
  rest(sessionId: string, window: ConversationWindow | undefined): void {
    const point = window && newestAt([window]);
    if (point !== undefined) this.points.set(sessionId, point);
  }

  /** Forgets the session's point, or every one once the connection changed: a new one restores. */
  forget(sessionId?: string): void {
    if (sessionId === undefined) this.points.clear();
    else this.points.delete(sessionId);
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
