// Which read of a backed name's work may open its popover (Lervo ADE rooms, "Mentions"). Reading
// the work takes the core a moment, so the popover opens only with the answer; meanwhile the
// pointer may have moved on.

/** How a read was started: by resting the pointer on the name, or by pressing it. */
export type ReadStart = "rest" | "press";

/**
 * The newest read is the only one that may open the popover. A read the pointer's rest started is
 * dropped when the pointer leaves the name before the answer comes, so no popover opens under a
 * pointer that is elsewhere (Orin, #1030); a press, or Return or Space, still opens it.
 */
export class OpeningReads {
  private newest = 0;
  private resting: number | null = null;

  /** A read starts; answers its number. */
  start(by: ReadStart): number {
    this.newest += 1;
    this.resting = by === "rest" ? this.newest : null;
    return this.newest;
  }

  /** The pointer left the name while the popover was not open. */
  left(): void {
    if (this.resting === this.newest) this.newest += 1;
    this.resting = null;
  }

  /** The popover closed: a read still on its way opens nothing. */
  closed(): void {
    this.newest += 1;
    this.resting = null;
  }

  /** Whether the answer to read `read` may open the popover. */
  opens(read: number): boolean {
    return read === this.newest;
  }
}
