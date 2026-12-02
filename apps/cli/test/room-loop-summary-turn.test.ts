import type { HostedDecodedEvent, HostedTranscriptItem } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { isDeliveredTurn, LEGACY_PAUSED_SUMMARY } from "../src/room-envelope.js";
import { LOOP_STREAK } from "../src/room-exchange-budget.js";
import { RoomLink } from "../src/room-link.js";
import { deliveredTurnEnd } from "../src/room-recovery.js";
import { type RoomContext, RoomRouter } from "../src/room-router.js";
import {
  applyRoutingChange,
  EMPTY_ROUTING_STATE,
  type RoutingState,
} from "../src/room-routing-state.js";
import { RoomRoutingStore, type RoutingFile } from "../src/room-routing-store.js";

const team = [
  { agentId: "agt_yuna", displayName: "Yuna", roleName: "Product Owner" },
  { agentId: "agt_noel", displayName: "Noel", roleName: "Core Engineer" },
  { agentId: "agt_haru", displayName: "Haru", roleName: "Core Engineer" },
];
const sessions = new Map(team.map(({ agentId }) => [agentId, `s-${agentId.slice(4)}`]));
const context = (agentId: string): RoomContext => ({
  workspaceId: "wsp_1",
  projectId: "prj_1",
  repositoryRoot: "/repo",
  provider: "claude",
  agentId,
  leadAgentId: "agt_yuna",
  team,
  sessions,
});
const said = (text: string): HostedDecodedEvent[] => [
  { kind: "status", event: "turn_started" },
  { kind: "item", content: { kind: "agent_message", text }, createdAtMs: 1 },
  { kind: "status", event: "turn_finished" },
];
const user = (text: string): HostedDecodedEvent[] => [
  { kind: "item", content: { kind: "user_message", text }, createdAtMs: 1 },
];

/** A conversation whose loop stopped, and processes that start over its routing state. */
async function stoppedLoop() {
  let kept: RoutingState = EMPTY_ROUTING_STATE;
  const file: RoutingFile = {
    update: (changes) => Promise.resolve((kept = changes.reduce(applyRoutingChange, kept))),
  };
  let next = 0;
  const start = async () => {
    const routing = new RoomRoutingStore(
      () => 1_000,
      file,
      undefined,
      () => false,
    );
    await routing.sync();
    const room = new RoomRouter(
      () => 1_000,
      () => `dlv_${++next}`,
      undefined,
      undefined,
      routing,
    );
    for (const { agentId } of team) room.know(`s-${agentId.slice(4)}`, context(agentId));
    return { room, routing };
  };
  const first = await start();
  let summary: { deliveryId: string; text: string } | undefined;
  let last: string | undefined;
  for (let index = 0; index < LOOP_STREAK && summary === undefined; index += 1) {
    const [from, to] = index % 2 === 0 ? (["noel", "Haru"] as const) : (["haru", "Noel"] as const);
    first.room.sent(`s-${from}`, last, []);
    const routed = first.room.observe(`s-${from}`, said(`@${to} ack ${index}`));
    const later = await Promise.all(routed.later);
    const out = [...routed.deliveries, ...later.flatMap((item) => item.deliveries)];
    summary = out.find((item) => item.agentId === "agt_yuna");
    last = out.find((item) => item.agentId !== "agt_yuna")?.deliveryId;
  }
  if (summary === undefined) throw new Error("the loop did not stop");
  await first.routing.sync();
  return { first, start, summary, file };
}

describe("a stopped loop's summary is never the owner's turn", () => {
  const still = (routing: RoomRoutingStore) => routing.stopsOf("wsp_1").length;

  it("leaves the loop stopped when it arrives as the delivery it is, also after a restart", async () => {
    const { first, start, summary } = await stoppedLoop();
    first.room.sent("s-yuna", summary.deliveryId, user(summary.text));
    expect(still(first.routing)).toBe(1);
    const second = await start();
    second.room.sent("s-yuna", summary.deliveryId, user(summary.text));
    expect(still(second.routing)).toBe(1);
    // A process that never knew the delivery still knows that it is one.
    second.room.sent("s-yuna", "dlv_unknown", user(summary.text));
    expect(still(second.routing)).toBe(1);
  });

  it("leaves the loop stopped when it arrives without its delivery ID, also after a restart", async () => {
    const { first, start, summary } = await stoppedLoop();
    first.room.sent("s-yuna", undefined, user(summary.text));
    expect(still(first.routing)).toBe(1);
    const second = await start();
    second.room.sent("s-yuna", undefined, user(summary.text));
    expect(still(second.routing)).toBe(1);
    expect(second.routing.heldPending("wsp_1")).not.toEqual([]);
    expect(second.routing.debtsOf("wsp_1")).toEqual([]);
    // Nor is it recalled later as something the owner said.
    second.room.sent("s-yuna", undefined, user(LEGACY_PAUSED_SUMMARY));
    expect(still(second.routing)).toBe(1);
    const told = second.room.observe("s-yuna", said("@Noel which of you holds it?"));
    expect(told.deliveries[0]?.text).not.toContain("- Owner:");

    // The owner's real words still resume it.
    second.room.sent("s-yuna", undefined, user("Noel takes it. Go on."));
    expect(still(second.routing)).toBe(0);
  });

  it("does not end a run of sends between conversations as the owner's turn does", async () => {
    const { summary } = await stoppedLoop();
    const spoke: string[] = [];
    const link = new RoomLink(
      (sessionId) => Promise.resolve(context(`agt_${sessionId.slice(2)}`)),
      () => undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        load: () => Promise.resolve([]),
        settle: () => Promise.resolve(),
        ownerSpoke: (workspaceId) => Promise.resolve(void spoke.push(workspaceId)),
      },
    );
    await link.opened("dec_1", "s-yuna", true);
    link.sent("dec_1", "s-yuna", undefined, user(summary.text));
    expect(spoke).toEqual([]);
    link.sent("dec_1", "s-yuna", undefined, user("Go on."));
    expect(spoke).toEqual(["wsp_1"]);
  });

  it("reads as delivered to owner-feedback capture and to transcript recovery", async () => {
    const { summary } = await stoppedLoop();
    expect(isDeliveredTurn(summary.text)).toBe(true);
    async function* transcript(): AsyncIterable<HostedTranscriptItem> {
      yield { content: { kind: "user_message", text: summary.text }, createdAtMs: 10_000 };
      yield {
        content: { kind: "agent_message", text: "Noel takes it." },
        createdAtMs: 10_001,
        endsTurn: true,
      };
    }
    expect(await deliveredTurnEnd(transcript(), 10_000)).toEqual({
      text: "Noel takes it.",
      endedAtMs: 10_001,
      ended: true,
    });
  });
});
