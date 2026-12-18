// A held message's text across a restart (ADR-0700, "Moving old records"): the
// routing state keeps a digest of the sender's message alone, and the text is the sender's agent
// message with that digest in its own transcript, said before the old room sent it.
import type { HostedTranscriptItem } from "@lervo/adapter-contract";

import { deliveryDigest } from "./room-envelope.js";
import type { ReadSessionTranscript } from "./room-session-transcript.js";

/**
 * Reads a held message back from its sender's session, or null when it cannot. `sentAtMs` is when
 * the old room sent it: its words were said before then, so the read starts from that time.
 */
export type ReadHeldMessage = (
  fromSessionId: string,
  digest: string,
  sentAtMs: number,
) => Promise<string | null>;

/**
 * How long before it was sent a held message may have been said. The old room noted a held
 * message as sent when its sender's turn ended (the exchange's `endedAtMs`), and one it lost at the
 * time of that same message, and the message was the last of that turn. So it was said just before
 * that time; a day leaves room for a turn's Stop hooks and slow writes many times over, and the
 * read costs what the session wrote in it, never the whole transcript (pli_03e6289a).
 */
const SAID_BEFORE_SENT_MS = 24 * 60 * 60 * 1000;
/** A provider may note a line a little after the core noted it was sent. */
const SENT_LEEWAY_MS = 60_000;

/** The digest a held delivery keeps of its sender's message. */
export const heldDigest = (message: string): string => deliveryDigest(message);

/**
 * The agent message in `items` whose digest is `digest`, or null when none is by `sentAtMs`. Every
 * message with the digest holds the same words, so the read stops at the first, and at the first
 * item said after the message was sent.
 */
async function heldTextIn(
  items: AsyncIterable<HostedTranscriptItem>,
  digest: string,
  sentAtMs: number,
): Promise<string | null> {
  for await (const { content, createdAtMs } of items) {
    if (createdAtMs > sentAtMs + SENT_LEEWAY_MS) return null;
    if (content.kind === "agent_message" && heldDigest(content.text) === digest)
      return content.text;
  }
  return null;
}

/** Reads a held message back from its sender's transcript, from a day before it was sent. */
export function heldMessageReader(transcript: ReadSessionTranscript): ReadHeldMessage {
  return async (fromSessionId, digest, sentAtMs) => {
    const items = await transcript(fromSessionId, sentAtMs - SAID_BEFORE_SENT_MS);
    return items === null ? null : heldTextIn(items, digest, sentAtMs);
  };
}
