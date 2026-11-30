// How a transcript item shows in a conversation (Lervo ADE rooms, "The ADE"): a delivered turn
// reads as its sender's message, not as the owner's words.
import type { HostedDecodedContent, HostedDecodedEvent } from "@lervo/adapter-contract";

import { readEnvelope } from "./room-envelope.js";

/**
 * A transcript item as a conversation shows it: a delivered turn reads as its sender's message,
 * with the conversation it crossed from when the reader asked for `peerOrigin`.
 */
export function roomTranscriptContent(
  content: HostedDecodedContent,
  peerOrigin = false,
): HostedDecodedContent {
  if (content.kind !== "user_message") return content;
  const read = readEnvelope(content.text);
  if (read === null) return content;
  return {
    kind: "peer_message",
    from: read.from,
    text: read.message,
    ...(peerOrigin && read.origin !== undefined ? { origin: read.origin } : {}),
  };
}

/** A decoded event without a peer message's `origin`, for a session host that does not read it. */
export function withoutOrigin(event: HostedDecodedEvent): HostedDecodedEvent {
  if (event.kind !== "item" || event.content.kind !== "peer_message") return event;
  if (event.content.origin === undefined) return event;
  const { origin: _origin, ...content } = event.content;
  return { ...event, content };
}
