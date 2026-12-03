// How a delivered turn shows in the conversation that receives it (Lervo ADE rooms, "Echoes"): as
// its sender's message, with the conversation it came from when that is another one.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import { readEnvelope } from "./room-envelope.js";

/** The events a delivered turn's echo becomes: never the owner's words. */
export function deliveredTurnEvents(
  event: { readonly createdAtMs: number },
  text: string,
): HostedDecodedEvent[] {
  const read = readEnvelope(text);
  if (read === null) return [];
  const { from, message, origin } = read;
  return [
    {
      kind: "item",
      content: {
        kind: "peer_message",
        from,
        text: message,
        ...(origin === undefined ? {} : { origin }),
      },
      createdAtMs: event.createdAtMs,
    },
  ];
}
