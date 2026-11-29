import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { roomPause } from "../src/features/conversation/model/room-pause";

function item(itemId: string, at: number, content: Partial<ConversationItem>): ConversationItem {
  return { itemId, createdAtMs: at, state: "complete", ...content } as ConversationItem;
}

const owner = (id: string, at: number) => item(id, at, { kind: "user_message", text: "Go on." });
const said = (id: string, at: number) => item(id, at, { kind: "agent_message", text: "Done." });
const paused = (id: string, at: number, limit = 48) =>
  item(id, at, {
    kind: "lervo_notice",
    code: "room_paused",
    parameters: { turns: limit, limit },
  });

describe("the exchange budget's pause", () => {
  it("holds from the room's paused line until the owner's next turn, in any session", () => {
    const lead = [owner("i1", 1000), said("i2", 2000)];
    // The paused line arrives in the session of the agent whose turn reached the budget.
    const member = [said("m1", 3000), paused("m2", 4000), said("m3", 5000)];
    expect(roomPause([lead, member])).toEqual({ limit: 48 });
    expect(roomPause([[...lead, owner("i3", 6000)], member])).toBeNull();
  });

  it("is lifted by the owner's turn in another session, and kept by the agents' summary", () => {
    const lead = [owner("i1", 1000), paused("i2", 2000, 12), said("i3", 3000)];
    expect(roomPause([lead])).toEqual({ limit: 12 });
    expect(roomPause([lead, [owner("m1", 1500)]])).toEqual({ limit: 12 });
    expect(roomPause([lead, [owner("m1", 3500)]])).toBeNull();
  });

  it("is the newest pause, and nothing without one", () => {
    expect(roomPause([[owner("i1", 1000), said("i2", 2000)]])).toBeNull();
    expect(roomPause([])).toBeNull();
    const twice = [paused("i1", 1000, 12), owner("i2", 2000), paused("i3", 3000, 48)];
    expect(roomPause([twice])).toEqual({ limit: 48 });
  });

  it("ignores the room's other lines", () => {
    const joined = item("i2", 2000, {
      kind: "lervo_notice",
      code: "room_joined",
      parameters: { agent: "Arin", by: "Ciel" },
    });
    expect(roomPause([[owner("i1", 1000), joined]])).toBeNull();
  });
});
