// What a reply on its way to the agent is known by: its number, what became of it, and what the
// working line says meanwhile. The reply itself waits in the outbox (`reply-outbox.ts`).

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
 * The numbers of one reply: the first, stored with its words before anything is sent, and each one
 * a retry takes, which `renumbered` stores in its place.
 */
export interface MessageNumbering {
  readonly first: string;
  readonly renumbered: (messageId: string) => void;
}

/** What a reply on its way waits for, as the working line says it. */
export type Holding = "sending" | "starting" | "checking";

/**
 * Asks with `check` after a reply that was on its way when the app ended, and holds the line as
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
