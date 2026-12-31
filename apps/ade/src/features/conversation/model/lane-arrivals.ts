// Which new rows of a joined agent's lane arrive, and which open with it (ADE motion, "Space").
import type { MemberLanes } from "./member-lanes";
import { stillOpens } from "./opening";
import type { StartPoints } from "./start-points";
import { emptyWindow } from "./window";

export class LaneArrivals {
  /**
   * The sessions whose lane showed what it opened with. Until then an item is part of what opens,
   * such as the growing reply an attach repeats, and shows with the page instead of arriving.
   */
  private readonly opened = new Set<string>();

  constructor(
    private readonly lanes: MemberLanes,
    private readonly starts: StartPoints,
    /** Whether the session is being attached or read now. */
    private readonly reads: (sessionId: string) => boolean,
  ) {}

  /** Takes the session's lane as one that showed what it opened with. */
  open(sessionId: string): void {
    this.opened.add(sessionId);
  }

  /** Forgets a session the conversation no longer follows. */
  forget(sessionId: string): void {
    this.opened.delete(sessionId);
  }

  /**
   * Marks a joined agent's new rows as arriving. While its lane is read, only what a session that
   * started in the open conversation said since does: heard before its page, its first words are in
   * the lane already as the page lands, and they took their space in one frame (pli_334a290e).
   */
  arrive(sessionId: string, itemIds: readonly string[]): void {
    if (itemIds.length === 0 || stillOpens()) return;
    const window = this.lanes.windowOf(sessionId) ?? emptyWindow;
    const said = this.watches(sessionId) ? itemIds : this.starts.since(sessionId, window);
    this.lanes.arrive(
      sessionId,
      itemIds.filter((itemId) => said.includes(itemId)),
    );
  }

  /**
   * Whether the person watches the session's lane, so its new rows arrive. What was said before the
   * lane shows opens with it, as its history does, and so does what is heard while the page is
   * read, unless the session just started (`arrive`).
   */
  private watches(sessionId: string): boolean {
    return this.lanes.shows(sessionId) && this.opened.has(sessionId) && !this.reads(sessionId);
  }
}
