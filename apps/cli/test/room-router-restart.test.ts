import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import type { ConversationNote } from "../src/conversation-notes.js";
import type { RoomEvent } from "../src/room-events.js";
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
import { RoomRoutingStore, type RoutingFile } from "../src/room-routing-store.js";

const team = [
  { agentId: "agt_elio", displayName: "Elio", roleName: "Product Owner" },
  { agentId: "agt_ciel", displayName: "Ciel", roleName: "Developer" },
  { agentId: "agt_arin", displayName: "Arin", roleName: "Researcher" },
];

function context(agentId: string): RoomContext {
  return {
    workspaceId: "wsp_1",
    projectId: "prj_1",
    repositoryRoot: "/repo",
    provider: "claude",
    agentId,
    team,
    sessions: new Map([
      ["agt_elio", "s-elio"],
      ["agt_ciel", "s-ciel"],
    ]),
  };
}

function said(text: string): HostedDecodedEvent[] {
  return [
    { kind: "status", event: "turn_started" },
    { kind: "item", content: { kind: "agent_message", text }, createdAtMs: 1 },
    { kind: "status", event: "turn_finished" },
  ];
}

function owner(text: string): HostedDecodedEvent[] {
  return [{ kind: "item", content: { kind: "user_message", text }, createdAtMs: 1 }];
}

/** What a turn's end set off, once the claims the routing state's file confirms are written. */
async function ended(routed: Routed & { later: Promise<Routed>[] }): Promise<RoomDelivery[]> {
  const later = await Promise.all(routed.later);
  return [...routed.deliveries, ...later.flatMap((item) => item.deliveries)];
}

/** A host whose resident process can end and start again over the same routing state file. */
function host() {
  let kept: RoutingState = EMPTY_ROUTING_STATE;
  const file: RoutingFile = {
    update: (changes) => Promise.resolve((kept = changes.reduce(applyRoutingChange, kept))),
  };
  let id = 0;
  const clock = { now: 1_000_000 };
  const notes: ConversationNote[] = [];
  const recorded: RoomEvent[] = [];
  /** Starts a resident process, which reads what the one before it left. */
  const start = async (known: readonly string[] = ["agt_elio", "agt_ciel"]) => {
    const routing = new RoomRoutingStore(() => clock.now, file);
    await routing.sync();
    const room = new RoomRouter(
      () => clock.now,
      () => `dlv_${++id}`,
      (_root, events) => void recorded.push(...events),
      (note) => void notes.push(note),
      routing,
    );
    for (const agentId of known) room.know(`s-${agentId.slice(4)}`, context(agentId));
    return { room, routing };
  };
  return { start, notes, recorded, clock };
}

/** Elio's turn mentions Ciel; answers the delivery the session host is to send. */
function mentionCiel(room: RoomRouter) {
  room.sent("s-elio", undefined, owner("Implement retries."));
  const [delivery] = room.observe("s-elio", said("@Ciel please implement retries.")).deliveries;
  if (delivery === undefined) throw new Error("The mention made no delivery.");
  return delivery;
}

describe("a room across a restart of the resident core", () => {
  it("returns the answer owed before the restart, with its note, once", async () => {
    const { start, notes } = host();
    const before = await start();
    const delivery = mentionCiel(before.room);
    before.room.sent("s-ciel", delivery.deliveryId, owner(delivery.text));
    await before.routing.sync();

    const after = await start();
    const answered = await ended(
      after.room.observe("s-ciel", said("Implemented with a 2 s default.")),
    );
    expect(answered.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(answered[0]?.text).toContain("[Lervo room] Answer from Ciel (Developer):");
    expect(notes).toEqual([
      expect.objectContaining({ agentId: "agt_ciel", text: "Implemented with a 2 s default." }),
    ]);
    await after.routing.sync();

    // The answer settled what Ciel owed, and that too outlives the process.
    const later = await start();
    expect(await ended(later.room.observe("s-ciel", said("One more thing.")))).toEqual([]);
    expect(notes).toHaveLength(1);
  });

  it("tells a waiting agent once when the turn asks another agent, and still answers after a restart", async () => {
    const { start, notes } = host();
    const before = await start();
    const delivery = mentionCiel(before.room);
    before.room.sent("s-ciel", delivery.deliveryId, owner(delivery.text));
    // Ciel's turn approves and asks Elio nothing, but mentions another agent: on 2026-11-30 such
    // turns kept their answers to the product owner owed, and a restart then erased them.
    const asked = await ended(
      before.room.observe("s-ciel", said("Approved. @Arin please update the notes.")),
    );
    expect(asked.map((item) => item.agentId)).toEqual(["agt_arin", "agt_elio"]);
    expect(asked[1]?.text).toContain("Approved. @Arin please update the notes.");
    expect(asked[1]?.text).toContain("Its answer to you is still owed");
    await before.routing.sync();

    const after = await start();
    // Told once: another turn that asks an agent reaches Elio no more.
    const again = await ended(after.room.observe("s-ciel", said("@Arin also the changelog.")));
    expect(again.map((item) => item.agentId)).toEqual(["agt_arin"]);
    // The answer stayed owed across the restart, and the turn that asks no one gives it.
    const done = await ended(after.room.observe("s-ciel", said("All done.")));
    expect(done.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(done[0]?.text).toContain("Continue your work with this answer.");
    expect(notes.map((note) => note.text)).toEqual(["Approved. @Arin please update the notes."]);
  });

  it("records a delivery the session host sends only after the restart", async () => {
    const { start, notes, recorded } = host();
    const before = await start();
    const delivery = mentionCiel(before.room);
    await before.routing.sync();

    const after = await start();
    expect(recorded.map((event) => event.type)).toEqual(["room.mention.recorded"]);
    after.room.sent("s-ciel", delivery.deliveryId, owner(delivery.text));
    expect(recorded.map((event) => event.type)).toEqual([
      "room.mention.recorded",
      "room.mention.delivered",
    ]);
    const answered = await ended(after.room.observe("s-ciel", said("Implemented.")));
    expect(answered.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(notes).toHaveLength(1);
  });

  it("delivers once when a turn's end arrives twice", async () => {
    const { start, notes } = host();
    const before = await start();
    const delivery = mentionCiel(before.room);
    before.room.sent("s-ciel", delivery.deliveryId, owner(delivery.text));
    await before.routing.sync();

    const after = await start();
    const finished: HostedDecodedEvent = { kind: "status", event: "turn_finished" };
    const first = await ended(after.room.observe("s-ciel", [...said("Implemented."), finished]));
    expect(first).toHaveLength(1);
    expect(await ended(after.room.observe("s-ciel", [finished]))).toEqual([]);
    expect(notes).toHaveLength(1);
  });

  it("routes a recovered turn once, whether or not its end arrives later", async () => {
    const { start, notes } = host();
    const before = await start();
    const delivery = mentionCiel(before.room);
    before.room.sent("s-ciel", delivery.deliveryId, owner(delivery.text));
    await before.routing.sync();

    const after = await start();
    const [open] = after.room.open();
    expect(open).toMatchObject({ held: false, turn: { sessionId: "s-ciel", depth: 1 } });
    if (open === undefined) return;
    const recovered = await after.room.recover(context("agt_ciel"), open.turn, "Implemented.");
    expect(recovered.deliveries.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(
      (await after.room.recover(context("agt_ciel"), open.turn, "Implemented.")).deliveries,
    ).toEqual([]);
    // The turn's own end, arriving after all, repeats nothing.
    expect(await ended(after.room.observe("s-ciel", said("Implemented.")))).toEqual([]);
    expect(after.room.open()).toEqual([]);
    expect(notes).toHaveLength(1);
  });

  it("shows when a recovered message was sent, not when it was recovered (#734)", async () => {
    for (const known of [true, false]) {
      const { start, clock } = host();
      const before = await start();
      const delivery = mentionCiel(before.room);
      before.room.sent("s-ciel", delivery.deliveryId, owner(delivery.text));
      await before.routing.sync();
      // Ciel's turn ended at 00:16:45; the core starts again 70 minutes later.
      clock.now += 70 * 60_000;
      const after = await start();
      const open = after.room.open()[0]!;
      const recovered = known
        ? await after.room.recover(context("agt_ciel"), open.turn, "Implemented.", 1_005_000)
        : await after.room.recover(context("agt_ciel"), open.turn, "Implemented.");
      const text = recovered.deliveries[0]?.text ?? "";
      expect(text).toContain("Implemented.");
      if (known) expect(text).toContain("[Lervo room] Sent 1970-01-01 00:16:45Z. ");
      // An unknown time is left out: a wrong one would make an old message look new.
      else expect(text).not.toContain("[Lervo room] Sent ");
    }
  });

  it("holds a delivered turn that still runs, so only its own end routes it", async () => {
    const { start } = host();
    const before = await start();
    const delivery = mentionCiel(before.room);
    before.room.sent("s-ciel", delivery.deliveryId, owner(delivery.text));
    await before.routing.sync();

    const after = await start();
    // The decoder opened again in the middle of the turn: its output arrives, not yet its end.
    after.room.observe("s-ciel", [
      { kind: "item", content: { kind: "agent_message", text: "Working on it." }, createdAtMs: 1 },
    ]);
    expect(after.room.open().map((open) => open.held)).toEqual([true]);
    const [finished] = await ended(
      after.room.observe("s-ciel", [{ kind: "status", event: "turn_finished" }]),
    );
    expect(finished?.text).toContain("Working on it.");
  });

  it("closes a delivered turn that ended with no message, and still returns a later answer", async () => {
    const { start, notes } = host();
    const { room } = await start();
    const delivery = mentionCiel(room);
    room.sent("s-ciel", delivery.deliveryId, owner(delivery.text));
    expect(
      await ended(room.observe("s-ciel", [{ kind: "status", event: "turn_finished" }])),
    ).toEqual([]);
    const [open] = room.open();
    expect(open?.held).toBe(false);
    if (open === undefined) return;
    expect((await room.recover(context("agt_ciel"), open.turn, null)).deliveries).toEqual([]);
    expect(room.open()).toEqual([]);
    expect(await ended(room.observe("s-ciel", said("Implemented.")))).toHaveLength(1);
    expect(notes).toEqual([]);
  });

  it("routes a turn that ended before its conversation loaded, once it loads", async () => {
    const { start, notes, clock } = host();
    const { room } = await start(["agt_elio"]);
    const delivery = mentionCiel(room);
    room.sent("s-ciel", delivery.deliveryId, owner(delivery.text));
    expect(await ended(room.observe("s-ciel", said("Implemented.")))).toEqual([]);
    expect(room.hasLate("s-ciel")).toBe(true);
    expect((await room.routeLate("s-ciel")).deliveries).toEqual([]);

    // The conversation loads ten minutes late; the message keeps the time its turn ended.
    clock.now += 10 * 60_000;
    room.know("s-ciel", context("agt_ciel"));
    const late = (await room.routeLate("s-ciel")).deliveries;
    expect(late.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(late[0]?.text).toContain("[Lervo room] Sent 1970-01-01 00:16:40Z. ");
    expect((await room.routeLate("s-ciel")).deliveries).toEqual([]);
    expect(notes).toHaveLength(1);
  });

  it("takes up a delivery another resident process made", async () => {
    const { start, notes, recorded } = host();
    // During a CLI upgrade the old process still ends turns while the new one takes new work.
    const old = await start();
    const current = await start();
    const delivery = mentionCiel(old.room);
    await old.routing.sync();

    current.room.sent("s-ciel", delivery.deliveryId, owner(delivery.text));
    expect(current.room.awaiting("s-ciel")).toBe(delivery.deliveryId);
    await current.routing.sync();
    current.room.adopt("s-ciel", delivery.deliveryId);
    expect(current.room.awaiting("s-ciel")).toBeNull();
    expect(recorded.map((event) => event.type)).toContain("room.mention.delivered");

    const answered = await ended(current.room.observe("s-ciel", said("Implemented.")));
    expect(answered.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(notes).toHaveLength(1);
  });
});
