// A held message's text across a restart (Lervo ADE rooms, "Turns that waited", section 2): the
// routing state keeps a digest of the sender's message alone, and the text is the sender's last
// agent message in its own transcript with that digest.
import type { HostedTranscriptItem } from "@lervo/adapter-contract";

import { deliveryDigest } from "./room-envelope.js";
import { sessionTranscript } from "./room-session-transcript.js";

/** Reads a held message back from its sender's session, or null when it cannot. */
export type ReadHeldMessage = (fromSessionId: string, digest: string) => Promise<string | null>;

/** The digest a held delivery keeps of its sender's message. */
export const heldDigest = (message: string): string => deliveryDigest(message);

/** The last agent message in `items` whose digest is `digest`, or null when none is. */
export async function heldTextIn(
  items: AsyncIterable<HostedTranscriptItem>,
  digest: string,
): Promise<string | null> {
  let found: string | null = null;
  for await (const item of items)
    if (item.content.kind === "agent_message" && heldDigest(item.content.text) === digest)
      found = item.content.text;
  return found;
}

/** The held message read back from the sender's transcript. */
export const readHeldMessage: ReadHeldMessage = async (fromSessionId, digest) => {
  const items = await sessionTranscript(fromSessionId);
  return items === null ? null : heldTextIn(items, digest);
};
