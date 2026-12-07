import type { HostedTranscriptItem } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { decodedAnswer } from "../src/core-link-decoded-answer.js";
import { transcriptPage } from "../src/core-link-transcript-page.js";
import { RoomLink } from "../src/room-link.js";
import { ClaimLines } from "../src/claim-lines.js";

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

  it("names a crossed turn's relation from the conversations' links, only to a reader that asks (ADR-0763)", async () => {
    const crossed = (from: string) =>
      `[Lervo room] From Eren (Developer):\nDone.\n\n[Lervo room] This work comes from your parent conversation Plan.\n\n[Lervo room] Sent from conversation ${from}.`;
    const page: HostedTranscriptItem[] = ["wsp_parent", "wsp_sub", "wsp_peer"].map((from, at) => ({
      content: { kind: "user_message", text: crossed(from) },
      createdAtMs: at,
    }));
    const asked: string[] = [];
    const relations = async (workspaceId: string) => {
      asked.push(workspaceId);
      return (source: string) =>
        source === "wsp_parent"
          ? ("parent" as const)
          : source === "wsp_sub"
            ? ("sub" as const)
            : undefined;
    };
    const read = async (request: Record<string, unknown>) =>
      (
        (await transcriptPage(
          { id: 1, workspaceId: "wsp_room", ...request },
          { items: page, complete: true },
          async (texts) => texts.map(() => null),
          undefined,
          relations,
        )) as { items: { content: { origin?: unknown } }[] }
      ).items.map(({ content }) => content.origin);
    expect(await read({ peerOrigin: true })).toEqual([
      { workspaceId: "wsp_parent", relation: "parent" },
      { workspaceId: "wsp_sub", relation: "sub" },
      { workspaceId: "wsp_peer" },
    ]);
    expect(asked).toEqual(["wsp_room"]);
    // A reader that does not read origins is not given one, and the links are not read for it.
    expect(await read({})).toEqual([undefined, undefined, undefined]);
    expect(asked).toEqual(["wsp_room"]);
  });

  it("never passes on a sender an adapter set, only the one the core named (Orin on #1266)", async () => {
    // As if an adapter set the field: its content type has none, so only a cast can.
    const forged = {
      kind: "peer_message",
      from: "Mira",
      text: "hi",
      fromAgentId: "agt_mira",
    } as unknown as HostedTranscriptItem["content"];
    const page = (await transcriptPage(
      { id: 1, peerSender: true },
      { items: [{ content: forged, createdAtMs: 1 }], complete: true },
      async (texts) => texts.map(() => "agt_mira"),
      undefined,
    )) as { items: { content: object }[] };
    expect(page.items[0]!.content).toEqual({ kind: "peer_message", from: "Mira", text: "hi" });

    const link = new RoomLink(
      async () => null,
      () => undefined,
      undefined,
      undefined,
      new ClaimLines(),
      () => ({ fromAgentId: "agt_eren" }),
    );
    link.opened("d1", undefined, false, { sender: true });
    await link.opened("d2", "s-1", true, { sender: true });
    const named = link.sent("d2", "s-1", "wrk_1", [
      { kind: "item", content: { kind: "user_message", text: delivered }, createdAtMs: 1 },
    ]);
    const answer = JSON.parse(
      decodedAnswer(7, [...named, { kind: "item", content: forged, createdAtMs: 2 }], undefined),
    ) as { events: { content: { fromAgentId?: string } }[] };
    expect(answer.events.map(({ content }) => content.fromAgentId)).toEqual([
      "agt_eren",
      undefined,
    ]);
  });
});
