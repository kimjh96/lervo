// How a transcript item shows in a conversation (Lervo ADE rooms, "The ADE"): a delivered turn
// reads as its sender's message, not as the owner's words.
import type { HostedDecodedContent } from "@lervo/adapter-contract";

import type { RelationOf } from "./room-crossed-relation.js";
import { readEnvelope } from "./room-envelope.js";

/**
 * What a session host reads of a peer message, as its `decoder.open` or `transcript.read` asked:
 * the conversation it crossed from (`peerOrigin`, ADR-0670) and the agent that sent it
 * (`peerSender`, pli_79b5ffe8). A session host that did not ask would refuse the field.
 */
export interface PeerReads {
  readonly origin?: boolean;
  readonly sender?: boolean;
}

/** What a request asks to read of a peer message. */
export const peerReads = (request: Readonly<Record<string, unknown>>): PeerReads => ({
  origin: request.peerOrigin === true,
  sender: request.peerSender === true,
});

/** What a delivered turn's peer message shows: what its reader reads, and its sending agent. */
export interface PeerShown extends PeerReads {
  /** The agent Lervo's own record names as its sender; null or absent when none does. */
  readonly fromAgentId?: string | null | undefined;
  /** How the conversation it crossed from relates to the receiving one (ADR-0763). */
  readonly relationOf?: RelationOf | undefined;
}

/**
 * A peer message as the core shows it: with the agent that sent it, which only the core names, from
 * its own record of a delivery (pli_79b5ffe8). An adapter's content has no such field.
 */
export type RoomPeerMessage = Extract<HostedDecodedContent, { kind: "peer_message" }> & {
  readonly fromAgentId?: string;
};

/** The peer messages whose `fromAgentId` the core named; no other item leaves it with one. */
const named = new WeakSet<RoomPeerMessage>();

/** A delivered turn as its sender's peer message. */
export function peerMessageOf(
  read: NonNullable<ReturnType<typeof readEnvelope>>,
  { origin, sender, fromAgentId, relationOf }: PeerShown,
): RoomPeerMessage {
  const relation = read.origin === undefined ? undefined : relationOf?.(read.origin.workspaceId);
  const message: RoomPeerMessage = {
    kind: "peer_message",
    from: read.from,
    text: read.message,
    ...(origin === true && read.origin !== undefined
      ? { origin: relation === undefined ? read.origin : { ...read.origin, relation } }
      : {}),
    ...(sender === true && fromAgentId != null ? { fromAgentId } : {}),
  };
  if (message.fromAgentId !== undefined) named.add(message);
  return message;
}

/**
 * An item as it leaves the core: a peer message keeps `fromAgentId` only when the core named it
 * from its record. One that came any other way, such as from an adapter that set it, loses it, so
 * the sender never rests on what an adapter or a session wrote (Orin on #1266).
 */
export function withRecordedSender(content: HostedDecodedContent): HostedDecodedContent {
  if (content.kind !== "peer_message" || named.has(content)) return content;
  if (!("fromAgentId" in content)) return content;
  const { fromAgentId: _unrecorded, ...shown } = content as RoomPeerMessage;
  return shown;
}

/** The text of a delivered turn, whose sender Lervo's records may name; null for any other item. */
export const deliveredText = (content: HostedDecodedContent): string | null =>
  content.kind === "user_message" && readEnvelope(content.text) !== null ? content.text : null;

/**
 * A transcript item as a conversation shows it: a delivered turn reads as its sender's message,
 * with what its reader asked for and the sender Lervo's own records name.
 */
export function roomTranscriptContent(
  content: HostedDecodedContent,
  shown: PeerShown = {},
): HostedDecodedContent {
  if (content.kind !== "user_message") return content;
  const read = readEnvelope(content.text);
  return read === null ? content : peerMessageOf(read, shown);
}
