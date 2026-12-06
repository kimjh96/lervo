import type { HostedTranscriptItem } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { transcriptPage } from "../src/core-link-transcript-page.js";

const delivered = "[Lervo room] From Eren (Developer):\nDone.\n\n[Lervo room] Work pli_1";
const items: HostedTranscriptItem[] = [
  { content: { kind: "user_message", text: delivered }, createdAtMs: 1 },
  { content: { kind: "user_message", text: "Go on." }, createdAtMs: 2 },
  // A provider's peer message names a session, never an agent of the team.
  { content: { kind: "peer_message", from: "Mira", text: "hi" }, createdAtMs: 3 },
];

describe("a transcript page's peer messages (pli_79b5ffe8)", () => {
  it("names a delivered turn's agent from Lervo's records, only to a reader that asks", async () => {
    const asked: (string | null)[][] = [];
    const senders = async (texts: readonly (string | null)[]) => {
      asked.push([...texts]);
      return texts.map((text) => (text === delivered ? "agt_eren" : null));
    };
    const read = (request: Record<string, unknown>) =>
      transcriptPage({ id: 1, ...request }, { items, complete: true }, senders, undefined);

    expect(await read({ peerSender: true })).toEqual({
      kind: "transcript.page",
      id: 1,
      complete: true,
      items: [
        {
          createdAtMs: 1,
          content: { kind: "peer_message", from: "Eren", text: "Done.", fromAgentId: "agt_eren" },
        },
        { createdAtMs: 2, content: { kind: "user_message", text: "Go on." } },
        { createdAtMs: 3, content: { kind: "peer_message", from: "Mira", text: "hi" } },
      ],
    });
    // Only a delivered turn's text is looked up, once for the page.
    expect(asked).toEqual([[delivered, null, null]]);

    const older = (await read({ peerOrigin: true })) as { items: { content: object }[] };
    expect(older.items[0]!.content).toEqual({ kind: "peer_message", from: "Eren", text: "Done." });
    expect(asked).toHaveLength(1);
  });
});
