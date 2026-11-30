// A progress turn is the word of an agent that owes an answer and asked another agent first. The
// agent that receives it takes a turn, and that turn is never its own answer to whoever waits
// for it (Lervo ADE rooms, "A turn that asks another agent first").
import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { turnTargets } from "../src/room-mentions.js";
import {
  RoomRouter,
  type RoomContext,
  type RoomDelivery,
  type Routed,
} from "../src/room-router.js";
import {
  applyRoutingChange,
  EMPTY_ROUTING_STATE,
  type RoutingState,
} from "../src/room-routing-state.js";
import { readRoutingState } from "../src/room-routing-read.js";
import { RoomRoutingStore, type RoutingFile } from "../src/room-routing-store.js";

const team = [
  { agentId: "agt_elio", displayName: "Elio", roleName: "Product Owner" },
  { agentId: "agt_ciel", displayName: "Ciel", roleName: "Developer" },
  { agentId: "agt_arin", displayName: "Arin", roleName: "Researcher" },
];
const sessions = { agt_elio: "s-elio", agt_ciel: "s-ciel", agt_arin: "s-arin" };
type AgentId = keyof typeof sessions;

const context = (agentId: string): RoomContext => ({
  workspaceId: "wsp_1",
  projectId: "prj_1",
  repositoryRoot: "/repo",
  provider: "claude",
  agentId,
  leadAgentId: "agt_elio",
  team,
  sessions: new Map(Object.entries(sessions)),
});

const said = (text: string): HostedDecodedEvent[] => [
  { kind: "item", content: { kind: "agent_message", text }, createdAtMs: 1 },
  { kind: "status", event: "turn_finished" },
];
const owner = (text: string): HostedDecodedEvent[] => [
  { kind: "item", content: { kind: "user_message", text }, createdAtMs: 1 },
];

/** A host whose resident process can end and start again over the same routing state file. */
function host() {
  let kept: RoutingState = EMPTY_ROUTING_STATE;
  const file: RoutingFile = {
    update: (changes) => Promise.resolve((kept = changes.reduce(applyRoutingChange, kept))),
  };
  let id = 0;
  const start = async () => {
    const routing = new RoomRoutingStore(() => 1_000_000, file);
    await routing.sync();
    const room = new RoomRouter(
      () => 1_000_000,
      () => `dlv_${++id}`,
      undefined,
      undefined,
      routing,
    );
    for (const [agentId, sessionId] of Object.entries(sessions))
      room.know(sessionId, context(agentId));
    return { room, routing };
  };
  return { start, state: () => kept };
}

async function all(routed: Routed & { later: Promise<Routed>[] }): Promise<RoomDelivery[]> {
  const later = await Promise.all(routed.later);
  return [...routed.deliveries, ...later.flatMap((item) => item.deliveries)];
}
const end = (room: RoomRouter, sessionId: string, text: string) =>
  all(room.observe(sessionId, said(text)));
const give = (room: RoomRouter, delivery: RoomDelivery) =>
  room.sent(sessions[delivery.agentId as AgentId], delivery.deliveryId, owner(delivery.text));
const to = (deliveries: readonly RoomDelivery[], agentId: string): RoomDelivery => {
  const delivery = deliveries.find((item) => item.agentId === agentId);
  if (delivery === undefined) throw new Error(`No delivery for ${agentId}.`);
  return delivery;
};

/**
 * Elio asks Ciel, Ciel asks Arin first, and Arin asks Elio first: Arin's turn reaches Ciel, which
 * waits for it, as progress. Answers that progress delivery.
 */
async function chain(room: RoomRouter): Promise<RoomDelivery> {
  give(room, to(await end(room, "s-elio", "@Ciel please implement retries."), "agt_ciel"));
  give(room, to(await end(room, "s-ciel", "@Arin is Retry-After in seconds?"), "agt_arin"));
  const progress = to(await end(room, "s-arin", "@Elio which API version?"), "agt_ciel");
  expect(progress.text).toContain("Arin asked another agent before finishing what you asked.");
  expect(progress.text).toContain("What you say now answers no one who waits for you");
  return progress;
}

describe("the turn a progress delivery starts", () => {
  it("keeps what its agent owes, so the agent's real answer still reaches the one that asked", async () => {
    const { room } = await host().start();
    give(room, await chain(room));
    // Ciel has nothing to add while it waits for Arin. Before, this went to Elio as Ciel's
    // answer, and the answer Ciel gave later reached nobody.
    expect(await end(room, "s-ciel", "Understood. I am waiting for Arin's answer.")).toEqual([]);

    const real = await end(room, "s-ciel", "Implemented retries with a 2 s default.");
    expect(real.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(real[0]?.text).toContain("[Lervo room] Answer from Ciel (Developer):");
    expect(real[0]?.text).toContain("Implemented retries with a 2 s default.");
    // Given once: what Ciel owed is settled now.
    expect(await end(room, "s-ciel", "One more thing.")).toEqual([]);
  });

  it("answers the agent it names, and asks an agent it mentions for the first time", async () => {
    const first = await host().start();
    give(first.room, await chain(first.room));
    // Naming the agent that waits is the answer to it, in a progress turn as in any other.
    const named = await end(first.room, "s-ciel", "@Elio retries are in, with a 2 s default.");
    expect(named.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(named[0]?.text).toContain("Continue your work with this answer.");
    expect(await end(first.room, "s-ciel", "Nothing more.")).toEqual([]);

    const second = await host().start();
    second.room.know("s-ciel", {
      ...context("agt_ciel"),
      team: [...team, { agentId: "agt_iris", displayName: "Iris", roleName: "Reviewer" }],
    });
    give(second.room, await chain(second.room));
    const asked = await end(second.room, "s-ciel", "@Iris please review the retry plan.");
    // Elio heard from Ciel's first turn that its answer is owed, so it hears nothing again.
    expect(asked.map((item) => item.agentId)).toEqual(["agt_iris"]);
    expect((await end(second.room, "s-ciel", "Done.")).map((item) => item.agentId)).toContain(
      "agt_elio",
    );
  });

  it("is an ordinary turn again once the owner speaks into it", async () => {
    const { room } = await host().start();
    give(room, await chain(room));
    room.sent("s-ciel", undefined, owner("Ship what you have."));
    const answered = await end(room, "s-ciel", "Shipped with a 2 s default.");
    expect(answered.map((item) => item.agentId)).toEqual(["agt_elio"]);
  });

  it("keeps what its agent owes when another process routes its end from the transcript", async () => {
    const { start, state } = host();
    const before = await start();
    const progress = await chain(before.room);
    await before.routing.sync();
    // The delivery waits in the routing state, marked, and so does the turn it delivers. Arin's
    // question to Elio waits there too, and is no progress.
    const waiting = new Map(state().deliveries.map((item) => [item.deliveryId, item.progress]));
    expect(waiting.get(progress.deliveryId)).toBe(true);
    expect([...waiting.values()]).toContain(undefined);
    give(before.room, progress);
    await before.routing.sync();
    const [turn] = state().receipts.filter((item) => item.sessionId === "s-ciel");
    expect(turn?.progress).toBe(true);
    expect(readRoutingState(JSON.parse(JSON.stringify(state())), 1_000_000)).toEqual(state());

    // The core restarts while Ciel's turn runs, and reads its end back from the transcript.
    const after = await start();
    const [open] = after.room.open("s-ciel");
    if (open === undefined) throw new Error("The progress turn is not open.");
    const read = await after.room.recover(context("agt_ciel"), open.turn, "Understood.");
    expect(read.deliveries).toEqual([]);
    const real = await end(after.room, "s-ciel", "Implemented retries with a 2 s default.");
    expect(real.map((item) => item.agentId)).toEqual(["agt_elio"]);
  });

  it("leaves the turn of an agent that owes nothing as it was", () => {
    expect(turnTargets([], new Set(), new Set(), true)).toEqual({
      targets: [],
      settled: [],
      told: [],
    });
    // Without progress, the turn that asks no one answers everyone who waits.
    expect(turnTargets([], new Set(["agt_elio"])).settled).toEqual(["agt_elio"]);
    expect(turnTargets([], new Set(["agt_elio"]), new Set(), true).settled).toEqual([]);
    expect(turnTargets(["agt_elio"], new Set(["agt_elio"]), new Set(), true).settled).toEqual([
      "agt_elio",
    ]);
  });
});
