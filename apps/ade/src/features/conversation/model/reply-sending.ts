// What a reply on its way to the agent is known by: its number, what became of it, and what the
// working line says meanwhile. The reply itself waits in the outbox (`reply-outbox.ts`).

import type { SentImage } from "@lervo/session-host-contract";

import { type PreparedImage, RequestFailure, type SessionHost } from "../../../ports";
import { newMessageNumber } from "./message-number";

/** What became of a reply the card still held when the app ended, as the session host says. */
export type ReplyOutcome = "written" | "returned" | "unknown" | "absent";

/**
 * The numbers of one reply: the first, stored with its words before anything is sent, and each one
 * a retry takes, which `renumbered` stores in its place.
 */
export interface MessageNumbering {
  readonly first: string;
  readonly renumbered: (messageId: string) => void;
}

/**
 * Whom a reply that mentions agents goes to, one after another, and who has it. The outbox stores
 * both, so a reply that reached some of them goes to the others alone when it is sent again.
 */
export interface HandingOver {
  /** The agents that have it from an earlier try, whom it never goes to again. */
  readonly has: readonly string[];
  /** Names everyone it goes to, in order, before it goes to anyone. */
  readonly to: (agentIds: readonly string[]) => void;
  /** An agent took it. */
  readonly took: (agentId: string) => void;
}

/** Answers what became of a message; undefined until the session host and the core can. */
export type Check = ((messageId: string) => Promise<ReplyOutcome>) | undefined;

/** How the open conversation sends a reply and asks after one. */
export interface Carrier {
  readonly send: (
    text: string,
    images: readonly PreparedImage[],
    numbering: MessageNumbering | undefined,
    handing: HandingOver,
  ) => Promise<void>;
  readonly check: Check;
  /** `check` without a word on the working line, for what may never have been sent. */
  readonly look?: Check;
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

/** A reply that failed so reached no provider: the session it was for had ended. */
const NOT_TAKEN: ReadonlySet<string> = new Set(["session_ended", "session_not_found"]);

/** One reply as the card gives it. */
interface Reply {
  readonly text: string;
  readonly images: readonly SentImage[];
  readonly numbering?: MessageNumbering;
}

/**
 * Sends a reply to the session `sessionId` names; it resolves once the provider received it. A
 * session that ended did not take it: `reopen` opens the session again, which may name another
 * one, and the reply goes out once more.
 */
export async function sendReply(
  client: SessionHost,
  sessionId: () => string,
  { text, images, numbering }: Reply,
  reopen: () => Promise<void>,
): Promise<void> {
  const send = (messageId: string | undefined) =>
    client.request({
      kind: "session.send",
      sessionId: sessionId(),
      text,
      ...(images.length === 0 ? {} : { images: [...images] }),
      ...(messageId === undefined ? {} : { messageId }),
    });
  try {
    // The first try has the number the card kept already.
    await send(numbering?.first);
  } catch (failure) {
    if (!(failure instanceof RequestFailure) || !NOT_TAKEN.has(failure.code)) throw failure;
    await reopen();
    // The retry is another message with a number of its own, which the card keeps before it goes.
    const again = numbering === undefined ? undefined : newMessageNumber();
    if (again !== undefined) numbering?.renumbered(again);
    await send(again);
  }
}
