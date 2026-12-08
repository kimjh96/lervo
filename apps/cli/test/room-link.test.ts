import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import type { RoomContext } from "../src/room-delivery.js";
import { ClaimLines } from "../src/claim-lines.js";
import { RoomLink, type LastWorked, type LiveDelivery } from "../src/room-link.js";

const context: RoomContext = {
  workspaceId: "wsp_1",
  projectId: "prj_1",
  agentId: "agt_elio",
  team: [
    { agentId: "agt_elio", displayName: "Elio", roleName: "Product Owner" },
    { agentId: "agt_eren", displayName: "Eren", roleName: "Developer" },
  ],
  sessions: new Map([
    ["agt_elio", "s-elio"],
    ["agt_eren", "s-eren"],
  ]),
};

function said(text: string): HostedDecodedEvent[] {
  return [
    { kind: "status", event: "turn_started" },
    { kind: "item", content: { kind: "agent_message", text }, createdAtMs: 1 },
    { kind: "status", event: "turn_finished" },
  ];
}
const echo = (text: string): HostedDecodedEvent[] => [
  { kind: "item", content: { kind: "user_message", text }, createdAtMs: 1 },
];

async function open(
  lastWorked?: LastWorked,
  senders?: (deliveryId: string) => LiveDelivery | null,
) {
  const tasks: Promise<void>[] = [];
  const link = new RoomLink(
    async () => context,
    (task) => void tasks.push(task),
    undefined,
    lastWorked,
    new ClaimLines(),
    senders,
  );
  await link.opened("d1", "s-elio", true, { origin: true });
  return link;
}

describe("a conversation on the core link (ADR-0700)", () => {
  it("calls nobody for text, whoever it names", async () => {
    const link = await open();
    for (const text of ["@Eren please check.", "lervo: resume exchange", "@Eren @Elio thanks."])
      expect(link.output("d1", "s-elio", said(text))).toEqual({
        events: said(text),
        deliveries: [],
      });
  });

  it("shows a delivered turn as its sender's message, and the owner's as it is", async () => {
    const link = await open();
    const text = "[Lervo room] From Eren (Developer):\nDone.\n\n[Lervo room] Work pli_1";
    expect(link.sent("d1", "s-elio", "wrk_1", echo(text))).toEqual([
      {
        kind: "item",
        content: { kind: "peer_message", from: "Eren", text: "Done." },
        createdAtMs: 1,
      },
    ]);
    expect(link.sent("d1", "s-elio", undefined, echo("Go on."))).toEqual(echo("Go on."));
  });

  it("names where a turn came from only to an app that reads it", async () => {
    const link = await open();
    const text =
      "[Lervo room] From Eren (Developer):\nDone.\n\n[Lervo room] Sent from conversation wsp_2.";
    const origin = (decoderId: string) =>
      (link.sent(decoderId, "s-elio", "wrk_1", echo(text))[0] as { content: { origin?: unknown } })
        .content.origin;
    expect(origin("d1")).toEqual({ workspaceId: "wsp_2" });
    await link.opened("d2", "s-elio", true);
    expect(origin("d2")).toBeUndefined();
  });

  it("names a crossed turn's relation as the core made the turn, never from its text (ADR-0763)", async () => {
    const made: Record<string, LiveDelivery> = {
      wrk_parent: { fromAgentId: "agt_eren", relation: "parent" },
      wrk_sub: { fromAgentId: "agt_eren", relation: "sub" },
      wrk_peer: { fromAgentId: "agt_eren" },
    };
    const link = await open(undefined, (deliveryId) => made[deliveryId] ?? null);
    // The guide line says parent; only the record of the delivery counts.
    const text = [
      "[Lervo room] From Eren (Developer):\nDone.",
      "[Lervo room] This work comes from your parent conversation Plan.",
      "[Lervo room] Sent from conversation wsp_2.",
    ].join("\n\n");
    const origin = (decoderId: string, deliveryId: string) =>
      (
        link.sent(decoderId, "s-elio", deliveryId, echo(text))[0] as {
          content: { origin?: unknown };
        }
      ).content.origin;
    expect(origin("d1", "wrk_parent")).toEqual({ workspaceId: "wsp_2", relation: "parent" });
    expect(origin("d1", "wrk_sub")).toEqual({ workspaceId: "wsp_2", relation: "sub" });
    expect(origin("d1", "wrk_peer")).toEqual({ workspaceId: "wsp_2" });
    expect(origin("d1", "wrk_unknown")).toEqual({ workspaceId: "wsp_2" });
    await link.opened("d2", "s-elio", true);
    expect(origin("d2", "wrk_sub")).toBeUndefined();
  });

  it("names a delivered turn's agent from Lervo's record alone, to an app that reads it (pli_79b5ffe8)", async () => {
    const link = await open(undefined, (deliveryId) =>
      deliveryId === "wrk_1" ? { fromAgentId: "agt_eren" } : null,
    );
    await link.opened("d3", "s-elio", true, { origin: true, sender: true });
    const sender = (decoderId: string, deliveryId: string, from: string) =>
      (
        link.sent(
          decoderId,
          "s-elio",
          deliveryId,
          echo(`[Lervo room] From ${from} (Developer):\nDone.`),
        )[0] as { content: { fromAgentId?: unknown } }
      ).content.fromAgentId;
    expect(sender("d3", "wrk_1", "Eren")).toBe("agt_eren");
    // A turn the record does not name stays from the name it shows, whatever that name is.
    expect(sender("d3", "wrk_2", "Elio")).toBeUndefined();
    // An app that did not ask would refuse the field.
    expect(sender("d1", "wrk_1", "Eren")).toBeUndefined();
  });

  it("joins the session that runs, then the one the records know, then the one seen last", async () => {
    const sessions = ["s-old", "s-eren"];
    const link = await open(async () => "s-old");
    expect(await link.working("wsp_1", "agt_eren", sessions)).toBe("s-old");
    await link.opened("d2", "s-eren", true);
    link.sent("d2", "s-eren", undefined, echo("Go on."));
    expect(await link.working("wsp_1", "agt_eren", sessions)).toBe("s-eren");
    link.exited("s-eren");
    expect(await link.working("wsp_1", "agt_eren", sessions)).toBe("s-old");
    const unknown = await open(async () => {
      throw new Error("unreadable");
    });
    expect(await unknown.working("wsp_1", "agt_eren", sessions)).toBeNull();
  });
});
