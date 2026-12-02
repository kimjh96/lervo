// A reply on its way to the agent (Orin and Yuna, 2026-12-02): the card keeps its words, which the
// saved draft holds across a restart, and reads only until the agent has them, so Enter or send
// pressed meanwhile never sends it twice.

/** What became of a reply the card still held when the app ended, as the session host says. */
export type ReplyOutcome = "written" | "returned" | "unknown" | "absent";

/** A number for a message of the owner's: `msg_` and 24 hex digits. */
export function newMessageNumber(
  random: (bytes: Uint8Array) => void = (bytes) => crypto.getRandomValues(bytes),
): string {
  const bytes = new Uint8Array(12);
  random(bytes);
  return `msg_${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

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
  /**
   * Asks what became of the reply the card held when the app ended; the card reads only until
   * the answer, so the reply is never sent twice. `known` hears the answer, or `unknown` when
   * nothing answers.
   */
  resume(check: () => Promise<ReplyOutcome>, known: (outcome: ReplyOutcome) => void): void {
    this.busy = true;
    this.changed(true);
    const done = (outcome: ReplyOutcome) => {
      this.busy = false;
      this.changed(false);
      known(outcome);
    };
    check().then(done, () => done("unknown"));
  }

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
