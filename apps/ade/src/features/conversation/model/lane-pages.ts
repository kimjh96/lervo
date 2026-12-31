// Reads a joined agent's history into its lane a page at a time, as `history-reads.ts` does for the
// lead: the page before the lane's first item, the page after its last, and the newest one a jump
// asks for. A read that failed keeps its code in the room's store with the item it started from.
import type { ConversationPageMessage } from "@lervo/session-host-contract";

import { failureCode } from "../../../ports";
import { shownEarlierFailure } from "./earlier-failure";
import type { MemberLanes } from "./member-lanes";
import type { PageSide } from "./page-reader";
import { useRoomStore } from "./room-store";
import { applyPage, applyReaderAtLiveEnd, emptyWindow } from "./window";

/** Reads one page of a joined agent's session. */
export type ReadLanePage = (
  sessionId: string,
  side: PageSide,
  anchor?: string,
) => Promise<ConversationPageMessage>;

export class LanePages {
  /** The sessions whose earlier, or later, page is being read. */
  private readonly reading = { before: new Set<string>(), after: new Set<string>() };

  constructor(
    private readonly lanes: MemberLanes,
    private readonly read: ReadLanePage,
    /** Whether the conversation still shows the room these lanes are of. */
    private readonly open: () => boolean,
    /** Whether the person stands at the live end, which a page read there does not change. */
    private readonly live: () => boolean,
  ) {}

  /** Reads the page before the lane's first item. One that failed is read again only when `again`. */
  async earlier(sessionId: string, again = false): Promise<void> {
    const window = this.lanes.windowOf(sessionId);
    const first = window?.items[0];
    if (window === undefined || !window.hasEarlier || first === undefined) return;
    const { earlierFailure } = useRoomStore.getState();
    const failed =
      earlierFailure?.sessionId === sessionId && shownEarlierFailure(earlierFailure, window);
    if (failed && !again) return;
    if (failed) useRoomStore.setState({ earlierFailure: null });
    await this.extend(sessionId, "before", first.itemId, (code) =>
      useRoomStore.setState({ earlierFailure: { sessionId, before: first.itemId, code } }),
    );
  }

  /** Reads the page after the lane's last item, when the lane does not reach the live end. */
  async later(sessionId: string): Promise<void> {
    const window = this.lanes.windowOf(sessionId);
    const last = window?.items.at(-1);
    if (window?.hasLater === true && last !== undefined)
      await this.extend(sessionId, "after", last.itemId, () => undefined);
  }

  /**
   * Shows the newest page of every lane that does not reach the live end, for "Jump to latest".
   * Resolves whether they all do.
   */
  async latest(): Promise<boolean> {
    useRoomStore.setState({ latestFailure: null });
    const reached = await Promise.all(this.lanes.sessions().map((id) => this.newest(id)));
    return this.open() && reached.every(Boolean);
  }

  private async newest(sessionId: string): Promise<boolean> {
    const window = this.lanes.windowOf(sessionId);
    const last = window?.items.at(-1);
    if (window?.hasLater !== true || last === undefined) return true;
    try {
      const page = await this.read(sessionId, "latest");
      this.lanes.change(sessionId, ({ moves }) =>
        applyPage(moves === undefined ? emptyWindow : { ...emptyWindow, moves }, page, "latest"),
      );
      return true;
    } catch (failure) {
      if (this.open())
        useRoomStore.setState({
          latestFailure: { sessionId, after: last.itemId, code: failureCode(failure) },
        });
      return false;
    }
  }

  private async extend(
    sessionId: string,
    side: "before" | "after",
    anchor: string,
    failed: (code: string) => void,
  ): Promise<void> {
    const reading = this.reading[side];
    if (reading.has(sessionId)) return;
    reading.add(sessionId);
    try {
      const page = await this.read(sessionId, side, anchor);
      // The list tells only the lead's window again where the person stands.
      this.lanes.change(sessionId, (window) =>
        applyReaderAtLiveEnd(applyPage(window, page, side, anchor), this.live()),
      );
    } catch (failure) {
      if (this.open()) failed(failureCode(failure));
    } finally {
      reading.delete(sessionId);
    }
  }
}
