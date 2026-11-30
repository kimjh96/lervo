import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import type { RoomEvent } from "../src/room-events.js";
import { RoomRouter, type RoomContext } from "../src/room-router.js";

const team = [
  { agentId: "agt_yuna", displayName: "Yuna", roleName: "Product Owner" },
  { agentId: "agt_sena", displayName: "Sena", roleName: "Release Operations" },
  { agentId: "agt_eren", displayName: "Eren", roleName: "ADE Engineer" },
];
const sessions = { agt_yuna: "s-yuna", agt_sena: "s-sena" };

/** A conversation Yuna leads; Sena has a session in it, and Eren has none yet. */
function context(agentId: string): RoomContext {
  return {
    workspaceId: "wsp_1",
    projectId: "prj_1",
    repositoryRoot: "/repo",
    provider: "claude",
    agentId,
    leadAgentId: "agt_yuna",
    team,
    sessions: new Map(Object.entries(sessions)),
  };
}

function said(text: string): HostedDecodedEvent[] {
  return [
    { kind: "status", event: "turn_started" },
    { kind: "item", content: { kind: "agent_message", text }, createdAtMs: 1 },
    { kind: "status", event: "turn_finished" },
  ];
}

const owner = (text: string): HostedDecodedEvent[] => [
  { kind: "item", content: { kind: "user_message", text }, createdAtMs: 1 },
];

function room() {
  let id = 0;
  const recorded: RoomEvent[] = [];
  const router = new RoomRouter(
    () => 1_000_000,
    () => `dlv_${++id}`,
    (_root, events) => void recorded.push(...events),
  );
  router.know("s-yuna", context("agt_yuna"));
  router.know("s-sena", context("agt_sena"));
  return { router, recorded };
}

const turn = "@Sena please hold the merge of 789, and @Eren check the decoder.";

describe("the owner's turn the interface could not check for mentions", () => {
  it("reaches each mentioned agent once when the lead's turn ends", () => {
    // On 2026-11-30 the check failed with command_unsupported, the turn reached the lead alone,
    // and the agent it asked to hold a merge merged ten minutes later.
    const { router, recorded } = room();
    expect(router.sent("s-yuna", undefined, owner(turn))).toEqual(owner(turn));
    const ended = router.observe("s-yuna", said("I will follow this up."));
    expect(ended.deliveries).toEqual([
      {
        deliveryId: "dlv_1",
        workspaceId: "wsp_1",
        agentId: "agt_sena",
        sessionId: "s-sena",
        text: turn,
      },
      {
        deliveryId: "dlv_2",
        workspaceId: "wsp_1",
        agentId: "agt_eren",
        sessionId: null,
        text: turn,
      },
    ]);

    // The session host writes it, and it shows as the owner's own message there.
    expect(router.sent("s-sena", "dlv_1", owner(turn))).toEqual(owner(turn));
    // An owner's mention needs no return, and leaves no mention record.
    expect(router.observe("s-sena", said("Holding the merge.")).deliveries).toEqual([]);
    expect(recorded).toEqual([]);

    // Once: the lead's later turns, and the same words reaching it again, send nothing more.
    expect(router.observe("s-yuna", said("Still on it.")).deliveries).toEqual([]);
    router.sent("s-yuna", undefined, owner(turn));
    expect(router.observe("s-yuna", said("Noted again.")).deliveries).toEqual([]);
  });

  it("sends nothing when the interface gave the turn to the mentioned agents itself", () => {
    const { router } = room();
    const both = "@Yuna and @Sena, and @Eren too: hold the merge of 789.";
    // The interface routes the others first: a running session by a send, a newcomer by a join.
    router.sent("s-sena", undefined, owner(both));
    router.ownerReached("wsp_1", both, "agt_eren");
    router.sent("s-yuna", undefined, owner(both));
    expect(router.observe("s-yuna", said("Understood.")).deliveries).toEqual([]);
    expect(router.observe("s-sena", said("Holding.")).deliveries).toEqual([]);
  });

  it("leaves an agent the lead's own turn mentions to that mention", () => {
    const { router } = room();
    router.sent("s-yuna", undefined, owner(turn));
    const ended = router.observe("s-yuna", said("@Sena please hold the merge of 789."));
    expect(ended.deliveries.map((item) => [item.agentId, item.text === turn])).toEqual([
      ["agt_eren", true],
      ["agt_sena", false],
    ]);
    expect(ended.deliveries[1]?.text).toContain("[Lervo room] From Yuna (Product Owner):");
  });

  it("checks a turn that ended with no message, and both turns the lead received in one", () => {
    const { router } = room();
    router.sent("s-yuna", undefined, owner("@Sena hold the merge."));
    router.sent("s-yuna", undefined, owner("@Eren check the decoder."));
    const ended = router.observe("s-yuna", [{ kind: "status", event: "turn_finished" }]);
    expect(ended.deliveries.map((item) => [item.agentId, item.text])).toEqual([
      ["agt_sena", "@Sena hold the merge."],
      ["agt_eren", "@Eren check the decoder."],
    ]);
  });

  it("gives the turn once to an agent whose conversation the core had not loaded", () => {
    // After the core restarts, every session's decoder opens again with its next request, and
    // its conversation loads some tens of milliseconds later. Before, the owner's first turn
    // then reached each agent it mentions twice: from the interface, and from the lead's end.
    let id = 0;
    const router = new RoomRouter(
      () => 1_000_000,
      () => `dlv_${++id}`,
    );
    router.know("s-yuna", context("agt_yuna"));
    const text = "@Sena please hold the merge of 789. @Yuna keep the plan current.";
    router.sent("s-sena", undefined, owner(text)); // the interface gives the turn to Sena first
    router.know("s-sena", context("agt_sena"));
    router.sent("s-yuna", undefined, owner(text)); // and to the lead last
    expect(router.observe("s-yuna", said("The plan is current.")).deliveries).toEqual([]);
  });

  it("counts a session that received the turn through a decoder that does not route", () => {
    const { router } = room();
    const text = "@Sena please hold the merge of 789. @Yuna keep the plan current.";
    router.ownerWrote("s-sena", owner(text));
    // A delivered turn written the same way is another agent's message, and counts for nothing.
    router.ownerWrote("s-sena", owner(`[Lervo room] From Eren (ADE Engineer):\n${turn}`));
    router.sent("s-yuna", undefined, owner(text));
    expect(router.observe("s-yuna", said("The plan is current.")).deliveries).toEqual([]);
    router.sent("s-yuna", undefined, owner(turn));
    expect(router.observe("s-yuna", said("On it.")).deliveries.map((item) => item.agentId)).toEqual(
      ["agt_sena", "agt_eren"],
    );
  });

  it("checks the lead's turn that ended before its own conversation loaded, once it loads", async () => {
    let id = 0;
    const router = new RoomRouter(
      () => 1_000_000,
      () => `dlv_${++id}`,
    );
    router.sent("s-yuna", undefined, owner(turn));
    expect(router.observe("s-yuna", said("I will follow this up.")).deliveries).toEqual([]);
    expect(router.hasLate("s-yuna")).toBe(true);

    router.know("s-yuna", context("agt_yuna"));
    const late = await router.routeLate("s-yuna");
    expect(late.deliveries.map((item) => [item.agentId, item.text])).toEqual([
      ["agt_sena", turn],
      ["agt_eren", turn],
    ]);
    expect(router.hasLate("s-yuna")).toBe(false);
    expect((await router.routeLate("s-yuna")).deliveries).toEqual([]);

    // A turn that ended with no message is checked as well.
    router.forget("s-yuna");
    router.sent("s-yuna", undefined, owner("@Eren check the decoder."));
    router.observe("s-yuna", [{ kind: "status", event: "turn_finished" }]);
    router.know("s-yuna", context("agt_yuna"));
    expect((await router.routeLate("s-yuna")).deliveries.map((item) => item.agentId)).toEqual([
      "agt_eren",
    ]);
  });

  it("checks only the lead's session, and never a delivered turn taken for the owner's", () => {
    const { router } = room();
    // A member receives the owner's turn only when the interface routed it there.
    router.sent("s-sena", undefined, owner("@Eren check the decoder."));
    expect(router.observe("s-sena", said("Passing it on.")).deliveries).toEqual([]);
    // A delivered turn written without its delivery reads as another agent's message.
    const delivered = "[Lervo room] From Sena (Release Operations):\n@Eren check the decoder.";
    router.sent("s-yuna", undefined, owner(delivered));
    expect(router.observe("s-yuna", said("Thanks.")).deliveries).toEqual([]);
  });
});
