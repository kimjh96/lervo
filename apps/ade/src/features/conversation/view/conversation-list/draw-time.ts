/**
 * How long the conversation's draws took, each from its first render to the last of its layout
 * effects, added up since the last `reset` (ADE conversation scroll, "The record of a scroll").
 */
export class DrawTime {
  /** When the draw under way began. */
  private beganAt: number | null = null;
  private took = 0;

  /** What the draws took since the last `reset`, in milliseconds. */
  get ms(): number {
    return this.took;
  }

  /**
   * Notes that React renders the conversation. A render that sets its own state is called again in
   * the same draw, which began with the first. React draws the conversation from its render to its
   * commit without a pause, so a draw it dropped is over before the next microtask.
   */
  begins(): void {
    if (this.beganAt !== null) return;
    this.beganAt = performance.now();
    queueMicrotask(() => (this.beganAt = null));
  }

  /** Notes, as the last of a commit's layout effects, that the draw is in the page. */
  ends(): void {
    if (this.beganAt !== null) this.took += performance.now() - this.beganAt;
    this.beganAt = null;
  }

  reset(): void {
    this.took = 0;
  }
}
