import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { DrawnLines } from "../src/features/conversation/model/drawn-lines";
import { recordedSender, roomView } from "../src/features/conversation/model/room";

const said = (at: number, text = "Done."): ConversationItem => ({
  kind: "agent_message",
  itemId: `i${at}`,
  createdAtMs: at,
  state: "complete",
  text,
});
const asked = (at: number): ConversationItem => ({ ...said(at), kind: "user_message" });
const lane = (items: ConversationItem[], hasEarlier = false) => ({
  items,
  hasEarlier,
  hasLater: false,
});
const ben = (items: ConversationItem[], hasEarlier = false) => ({
  agentId: "agt_ben",
  sessionId: "b",
  window: lane(items, hasEarlier),
});

/** One open conversation, which `lines` gives the speaker lines of as its sessions stand. */
function conversation() {
  const drawn = new DrawnLines();
  return (lead: ReturnType<typeof lane>, ...members: ReturnType<typeof ben>[]) => {
    const lines = () => [
      ...roomView(lead, "agt_ada", members, recordedSender, new WeakMap(), drawn).changes,
    ];
    const first = lines();
    // A view may be worked out twice for the same rows.
    expect(lines()).toEqual(first);
    return first;
  };
}

describe("where a conversation begins to name its speakers", () => {
  const alone = lane([asked(1), said(2), asked(3), said(4)]);

  it("is the first row of another agent, and the agent before it stays unnamed", () => {
    const lines = conversation();
    expect(lines(alone)).toEqual([]);
    expect(lines(lane([...alone.items, said(6), asked(7), said(8)]), ben([said(5)]))).toEqual([
      "b:i5",
      "i6",
      "i8",
    ]);
  });

  it("is not where an agent joined that shows no row yet", () => {
    expect(conversation()(alone, ben([]))).toEqual([]);
    expect(conversation()(alone, ben([said(5, "")]))).toEqual([]);
  });

  it("is not a message from another conversation", () => {
    const crossed: ConversationItem = {
      ...said(3),
      kind: "peer_message",
      from: "Mira",
      origin: { workspaceId: "wsp_1", relation: "parent" },
    };
    const lines = conversation()(lane([said(2), said(4), asked(5), said(6)]), ben([crossed]));
    expect(lines).toEqual(["b:i3", "i4"]);
  });

  it("is before the rows when another agent spoke before them, or may have", () => {
    const later = lane([said(4), asked(5), said(6)], true);
    expect(conversation()(later, ben([said(2)]))).toEqual(["i4", "i6"]);
    expect(conversation()(alone, ben([said(9)], true))).toEqual(["i2", "i4", "b:i9"]);
  });

  it("is known with the lead's earlier pages unread, once the others' beginnings are", () => {
    const later = lane([said(4), asked(5), said(6)], true);
    expect(conversation()(later, ben([said(9)]))).toEqual(["b:i9"]);
  });

  it("names no row already there as an agent with an unread beginning joins", () => {
    const lines = conversation();
    lines(alone);
    expect(lines(lane([...alone.items, said(6)]), ben([said(5)], true))).toEqual(["b:i5", "i6"]);
    // Nor as the same agent's earlier words turn out to stand before them all.
    const shown = conversation();
    shown(lane(alone.items, true));
    expect(shown(lane(alone.items, true), ben([said(0), said(5)]))).toEqual(["b:i5"]);
  });

  it("unnames no row already there as history tells that nobody spoke before", () => {
    const lines = conversation();
    const shown = [said(4), asked(5), said(6)];
    expect(lines(lane(shown, true), ben([said(9)], true))).toEqual(["i4", "i6", "b:i9"]);
    const whole = lane([said(1), asked(2), said(3), ...shown]);
    expect(lines(whole, ben([said(9)]))).toEqual(["i4", "i6", "b:i9"]);
  });

  it("keeps the names once the agent that began them is gone from the conversation", () => {
    const lines = conversation();
    lines(lane([said(2), said(6)]), ben([said(5)]));
    expect(lines(lane([said(2), said(6)]))).toEqual(["i6"]);
  });

  it("names only the row after a line that lands late, and those that come later", () => {
    const lines = conversation();
    const lead = [said(2), said(4), asked(5), said(6), asked(7), said(8)];
    lines(lane(lead));
    expect(lines(lane(lead), ben([said(3)]))).toEqual(["b:i3", "i4"]);
    expect(lines(lane([...lead, asked(9), said(10)]), ben([said(3)]))).toEqual([
      "b:i3",
      "i4",
      "i10",
    ]);
    // Opened again, each of the lead's turns is named.
    expect(conversation()(lane(lead), ben([said(3)]))).toEqual(["b:i3", "i4", "i6", "i8"]);
  });

  it("keeps a row's line when its own agent's words land right before it", () => {
    const lines = conversation();
    expect(lines(lane([said(2), said(8)]), ben([said(5)]))).toEqual(["b:i5", "i8"]);
    expect(lines(lane([said(2), said(6), said(8)]), ben([said(5)]))).toEqual(["b:i5", "i6", "i8"]);
  });
});
