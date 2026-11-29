// How a delivered turn shows in the conversation that receives it (Lervo ADE rooms, "Echoes"): as
// its sender's message, opened by a line naming where it came from when it crossed conversations.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import { readEnvelope } from "./room-envelope.js";
import type { HandOffOrigin } from "./room-handoffs.js";

/** Makes a quiet Lervo line, stamped as the router stamps its own. */
export type NoticeOf = (
  code: string,
  parameters: Record<string, string | number>,
) => HostedDecodedEvent;

/**
 * The events a delivered turn's echo becomes. A delivered turn is never the owner's: it shows as
 * its sender's message, or not at all when it only asks for a summary that the paused line already
 * announced. Work handed out from another conversation opens with who handed it, and from where.
 */
export function deliveredTurnEvents(
  event: { readonly createdAtMs: number },
  text: string,
  origin: HandOffOrigin | undefined,
  notice: NoticeOf,
): HostedDecodedEvent[] {
  const read = readEnvelope(text);
  if (read === null) return [];
  const peer: HostedDecodedEvent = {
    kind: "item",
    content: { kind: "peer_message", from: read.from, text: read.message },
    createdAtMs: event.createdAtMs,
  };
  if (origin === undefined) return [peer];
  return [
    notice(origin.code, {
      agent: read.from,
      workspace: origin.workspace,
      ...(origin.relation === undefined ? {} : { relation: origin.relation }),
    }),
    peer,
  ];
}
