// The notice a cut-off turn leaves (Lervo ADE rooms, "A turn that was cut off") is Lervo's line
// wherever it goes, and goes only to an agent that waits for the cut turn's answer.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import { advertisedCoreRequestNames } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { commandAnswer } from "../src/core-link-commands.js";
import type { CoreLinkHandlers } from "../src/core-link-handlers.js";

import { RoomRouter, type RoomContext, type RoomDelivery } from "../src/room-router.js";

const team = [
  { agentId: "agt_elio", displayName: "Elio", roleName: "Product Owner" },
  { agentId: "agt_ciel", displayName: "Ciel", roleName: "Developer" },
  { agentId: "agt_arin", displayName: "Arin", roleName: "Researcher" },
];
const sessions = { agt_elio: "s-elio", agt_ciel: "s-ciel", agt_arin: "s-arin" };

/** A sub-conversation that Elio started from `wsp_parent`, where it asks its teammates. */
const context = (agentId: string): RoomContext => ({
  workspaceId: "wsp_sub",
  projectId: "prj_1",
  repositoryRoot: "/repo",
  provider: "claude",
  agentId,
  team,
  sessions: new Map(Object.entries(sessions)),
  parent: { workspaceId: "wsp_parent", startedBy: "agt_elio" },
});

const said = (text: string): HostedDecodedEvent[] => [
  { kind: "item", content: { kind: "agent_message", text }, createdAtMs: 1 },
  { kind: "status", event: "turn_finished" },
];
const owner = (text: string): HostedDecodedEvent[] => [
  { kind: "item", content: { kind: "user_message", text }, createdAtMs: 1 },
];

function room() {
  let id = 0;
  const router = new RoomRouter(
    () => 1_000_000,
    () => `dlv_${++id}`,
  );
  for (const [agentId, sessionId] of Object.entries(sessions))
    router.know(sessionId, context(agentId));
  return router;
}

async function end(router: RoomRouter, sessionId: string, text: string): Promise<RoomDelivery[]> {
  const out = router.observe(sessionId, said(text));
  return [...out.deliveries, ...(await Promise.all(out.later)).flatMap((item) => item.deliveries)];
}

/** The delivered turn open in a session, whose process then ends in the middle of it. */
function cutIn(router: RoomRouter, sessionId: string, agentId: string) {
  const [open] = router.open(sessionId);
  if (open === undefined) throw new Error(`No delivered turn is open in ${sessionId}.`);
  router.forget(sessionId);
  router.know(sessionId, context(agentId));
  return router.interrupt(context(agentId), open.turn);
}

describe("the notice of a turn that was cut off", () => {
  it("is advertised, so a session host closes a decoder only for a core that follows the rule", async () => {
    expect(advertisedCoreRequestNames).toContain("room.interrupted");
    const handlers = { listWorkspaces: () => Promise.resolve({}) } as unknown as CoreLinkHandlers;
    const listed = commandAnswer(handlers, "workspace.list", {});
    if (listed.kind !== "result") throw new Error("workspace.list answers a result.");
    expect(await listed.run()).toMatchObject({
      commands: expect.arrayContaining(["room.interrupted"]) as unknown,
    });
  });

  it("reaches the starter of a sub-conversation as Lervo's line, never as the agent's report", async () => {
    const router = room();
    const [toCiel] = await end(router, "s-elio", "@Ciel please implement retries.");
    router.sent("s-ciel", toCiel?.deliveryId, owner(toCiel?.text ?? ""));

    const told = await cutIn(router, "s-ciel", "agt_ciel");
    // Elio is reached in the conversation it started this one from.
    expect(told.deliveries.map((item) => [item.agentId, item.workspaceId])).toEqual([
      ["agt_elio", "wsp_parent"],
    ]);
    const text = told.deliveries[0]?.text ?? "";
    expect(text).toContain("[Lervo room] From Ciel (Developer):");
    expect(text).toContain("Ciel's session ended in the middle of the turn your mention started");
    expect(text).toContain("The line above is Lervo's, not Ciel's words");
    expect(text).toContain("your mention reaches Ciel in the conversation named below");
    expect(text).toContain("[Lervo room] Sent from conversation wsp_sub.");
    // Before, it carried the report's guide, and read as Ciel reporting about itself.
    expect(text).not.toContain("reports from a sub-conversation");
    // Told once, and what Ciel owed is settled.
    expect(await end(router, "s-ciel", "All done.")).toEqual([]);
  });

  it("goes only to an agent the cut turn's agent owes an answer", async () => {
    const router = room();
    // Arin asks Ciel, and Ciel answers: the answer starts a turn in Arin's session.
    const [toCiel] = await end(router, "s-arin", "@Ciel is Retry-After in seconds?");
    router.sent("s-ciel", toCiel?.deliveryId, owner(toCiel?.text ?? ""));
    const [answer] = await end(router, "s-ciel", "Yes, in seconds.");
    expect(answer?.agentId).toBe("agt_arin");
    router.sent("s-arin", answer?.deliveryId, owner(answer?.text ?? ""));

    // Arin's process ends in the middle of that turn. Ciel asked nothing and waits for nothing.
    expect((await cutIn(router, "s-arin", "agt_arin")).deliveries).toEqual([]);
    expect(router.open("s-arin")).toEqual([]);

    // A turn a mention started still tells the agent that asked, in its own conversation.
    const [again] = await end(router, "s-arin", "@Ciel and in milliseconds on v2?");
    router.sent("s-ciel", again?.deliveryId, owner(again?.text ?? ""));
    const told = await cutIn(router, "s-ciel", "agt_ciel");
    expect(told.deliveries.map((item) => [item.agentId, item.workspaceId])).toEqual([
      ["agt_arin", "wsp_sub"],
    ]);
    expect(told.deliveries[0]?.text).toContain(
      "your mention starts a new turn there, and its answer returns to you.",
    );
    expect(told.deliveries[0]?.text).not.toContain("Sent from conversation");
  });
});
