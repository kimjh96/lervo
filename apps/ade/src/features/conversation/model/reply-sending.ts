// A reply on its way to the agent (Orin and Yuna, 2026-12-02): the card keeps its words, which the
// saved draft holds across a restart, and reads only until the agent has them, so Enter or send
// pressed meanwhile never sends it twice.

/** One reply at a time. */
export class ReplySending {
  private busy = false;

  /** `changed` hears whether a reply is being sent, as it starts and as it ends. */
  constructor(private readonly changed: (sending: boolean) => void) {}

  get sending(): boolean {
    return this.busy;
  }

  /**
   * Sends with `run`, unless a reply is being sent; answers whether it started. `sent` empties the
   * card once the agent has the reply; a reply that comes back stays in the card for `failed`.
   */
  send(run: () => Promise<void>, sent: () => void, failed: (failure: unknown) => void): boolean {
    if (this.busy) return false;
    this.busy = true;
    this.changed(true);
    const done = () => {
      this.busy = false;
      this.changed(false);
    };
    run().then(
      () => {
        done();
        sent();
      },
      (failure: unknown) => {
        done();
        failed(failure);
      },
    );
    return true;
  }
}
