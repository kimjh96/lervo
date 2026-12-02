import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { applyAppended, emptyWindow } from "../src/features/conversation/model/window";
import { roomPause } from "../src/features/conversation/model/room-pause";

function item(itemId: string, at: number, content: Partial<ConversationItem>): ConversationItem {
  return { itemId, createdAtMs: at, state: "complete", ...content } as ConversationItem;
}

const owner = (id: string, at: number) => item(id, at, { kind: "user_message", text: "Go on." });
const said = (id: string, at: number) => item(id, at, { kind: "agent_message", text: "Done." });
const paused = (id: string, at: number, decider = "Yuna") =>
  item(id, at, {
    kind: "lervo_notice",
    code: "room_paused",
    parameters: {
      turns: 6,
      limit: 6,
      reason: "loop",
      agents: "Arin, Ciel",
      waiting: 2,
      decider,
    },
  });
// A core from before loops names only the turns and the limit.
const pausedBefore = (id: string, at: number) =>
  item(id, at, {
    kind: "lervo_notice",
    code: "room_paused",
    parameters: { turns: 48, limit: 48 },
  });
const resumed = (id: string, at: number) =>
  item(id, at, {
    kind: "lervo_notice",
    code: "room_exchange_resumed",
    parameters: { by: "Yuna", released: 2 },
  });

describe("a stopped loop", () => {
  it("holds from the room's paused line until the owner's next turn, in any session", () => {
    const lead = [owner("i1", 1000), said("i2", 2000)];
    // The paused line arrives in the session of the agent whose turn stopped the loop.
    const member = [said("m1", 3000), paused("m2", 4000), said("m3", 5000)];
    expect(roomPause([lead, member])).toEqual({ decider: "Yuna" });
    expect(roomPause([[...lead, owner("i3", 6000)], member])).toBeNull();
  });

  it("is lifted by a later resume line in any session, and kept by an earlier one", () => {
    const lead = [owner("i1", 1000), paused("i2", 3000, "Ciel"), said("i3", 4000)];
    expect(roomPause([lead, [resumed("m1", 2000)]])).toEqual({ decider: "Ciel" });
    expect(roomPause([lead, [resumed("m1", 5000)]])).toBeNull();
    expect(roomPause([[...lead, resumed("i4", 5000)]])).toBeNull();
  });

  it("is lifted by the owner's turn in another session, and kept by the agents' summary", () => {
    const lead = [owner("i1", 1000), paused("i2", 2000), said("i3", 3000)];
    expect(roomPause([lead, [owner("m1", 1500)]])).toEqual({ decider: "Yuna" });
    expect(roomPause([lead, [owner("m1", 3500)]])).toBeNull();
  });

  it("is kept by Lervo's summary when that arrives as a user message, as after a restart", () => {
    const summary = item("i3", 3000, {
      kind: "user_message",
      text: "[Lervo room] From Lervo (Coordination):\nLervo stopped a loop in this conversation.\n\n[Lervo room] Lervo sent this about your own work here; nobody waits on an answer.",
    });
    const shown = applyAppended(emptyWindow, [owner("i1", 1000), paused("i2", 2000), summary]);
    expect(roomPause([shown.items])).toEqual({ decider: "Yuna" });
  });

  it("names no one to decide from a core that sends only turns and limit", () => {
    expect(roomPause([[owner("i1", 1000), pausedBefore("i2", 2000)]])).toEqual({ decider: null });
    expect(roomPause([[owner("i1", 1000), paused("i2", 2000, "")]])).toEqual({ decider: null });
  });

  it("is the newest stop, and nothing without one", () => {
    expect(roomPause([[owner("i1", 1000), said("i2", 2000)]])).toBeNull();
    expect(roomPause([])).toBeNull();
    const twice = [paused("i1", 1000, "Ciel"), resumed("i2", 2000), paused("i3", 3000)];
    expect(roomPause([twice])).toEqual({ decider: "Yuna" });
  });

  it("ignores the room's other lines", () => {
    const joined = item("i2", 2000, {
      kind: "lervo_notice",
      code: "room_joined",
      parameters: { agent: "Arin", by: "Ciel" },
    });
    const held = item("i3", 3000, {
      kind: "lervo_notice",
      code: "room_exchange_held",
      parameters: { waiting: 1, agent: "Arin", reason: "window" },
    });
    expect(roomPause([[owner("i1", 1000), joined, held]])).toBeNull();
  });
});
