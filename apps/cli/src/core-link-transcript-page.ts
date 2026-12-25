// A `transcript.page` answer (core-link protocol): each item as a conversation shows it, a delivered
// turn as its sender's message with what the reader asked to read of it.
import type { HostedDecodedContent } from "@lervo/adapter-contract";

import { shownContent } from "./core-link-decoded-answer.js";
import type { RelationOf } from "./room-crossed-relation.js";
import type { DeliverySenders } from "./room-link.js";
import { deliveredText, peerReads, roomTranscriptContent } from "./room-transcript-content.js";
import type { TranscriptPage } from "./workspace-transcript-service.js";

export async function transcriptPage(
  request: { readonly id: number } & Readonly<Record<string, unknown>>,
  { items, complete, resume, afterLost }: TranscriptPage,
  senders: DeliverySenders["readBack"],
  annotate: ((content: HostedDecodedContent) => HostedDecodedContent) | undefined,
  relations?: (workspaceId: string) => Promise<RelationOf>,
): Promise<object> {
  const reads = peerReads(request);
  // Senders come from Lervo's records of its calls, never from the text (pli_79b5ffe8).
  const sentBy =
    reads.sender === true ? await senders(items.map(({ content }) => deliveredText(content))) : [];
  // Relations come from the conversations' links, never from the text (ADR-0763).
  const workspaceId = request.workspaceId;
  const relationOf =
    reads.origin === true && relations !== undefined && typeof workspaceId === "string"
      ? await relations(workspaceId)
      : undefined;
  return {
    kind: "transcript.page",
    id: request.id,
    complete,
    // Only to a session host that asked: an older one refuses a field it does not know.
    ...(request.resume === true && resume !== undefined ? { resume } : {}),
    ...(afterLost === true ? { afterLost } : {}),
    items: items.map((item, at) => ({
      // Only what the contract names: an item's turn-end mark stays in the core.
      createdAtMs: item.createdAtMs,
      content: shownContent(
        roomTranscriptContent(item.content, { ...reads, fromAgentId: sentBy[at], relationOf }),
        annotate,
      ),
    })),
  };
}
