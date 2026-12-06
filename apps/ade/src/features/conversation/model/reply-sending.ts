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

/**
 * The numbers of one reply: the first, kept beside the draft before anything is sent, and each
 * one a retry takes, which `renumbered` keeps in its place.
 */
export interface MessageNumbering {
  readonly first: string;
  readonly renumbered: (messageId: string) => void;
}

/**
 * The numbers of a reply about to be sent, its first one kept by `keep` at once, before anything
 * is sent; none where the session host takes no number.
 */
export function numberReply(
  keep: ((messageId: string) => void) | undefined,
  make: () => string = newMessageNumber,
): MessageNumbering | undefined {
  if (keep === undefined) return undefined;
  const numbering = { first: make(), renumbered: keep };
  keep(numbering.first);
  return numbering;
}

/** What the reply card waits for while it reads only, as the working line says it. */
export type Holding = "sending" | "starting" | "checking";

/**
 * Asks with `check` after the reply the card held when the app ended, and holds the card as
 * "checking" meanwhile: `hold` starts the hold and answers how to end it, which happens however the
 * check ends.
 */
export async function checkHeld<T>(
  hold: (holding: Holding) => () => void,
  check: () => Promise<T>,
): Promise<T> {
  const release = hold("checking");
  try {
    return await check();
  } finally {
    release();
  }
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

/**
 * A sent reply and whom it went to: the lead, as `to: null`, or, routed, the agents named instead.
 */
export interface SentReply<Source> {
  readonly source: Source;
  readonly to: readonly string[] | null;
}

/**
 * Whether an agent a sent reply went to now works, so the line lets go of "sending": the lead's
 * turn for a reply to the lead, or a session of an agent it was routed to. A reply routed away
 * from the lead never lets go on the lead's own work.
 */
export function replyTaken(
  sent: SentReply<unknown>,
  leadWorks: boolean,
  lanes: Iterable<{ readonly agentId: string; readonly sessionId: string }>,
  works: (sessionId: string) => boolean,
): boolean {
  const to = sent.to;
  if (to === null) return leadWorks;
  for (const lane of lanes) if (to.includes(lane.agentId) && works(lane.sessionId)) return true;
  return false;
}
