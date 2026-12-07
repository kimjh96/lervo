import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { roomView } from "../src/features/conversation/model/room";
import { rowMarks } from "../src/features/conversation/view/row-marks";

const tool = (id: string, at: number): ConversationItem => ({
  kind: "tool_activity",
  itemId: id,
  createdAtMs: at,
  state: "complete",
  tool: { name: "Read", status: "succeeded", calls: 1 },
});
const lane = (items: ConversationItem[]) => ({ items, hasEarlier: false, hasLater: false });

describe("a conversation row's marks", () => {
  it("marks where the speaker changes, so another speaker's run never joins the run before it (pli_d9d48b16)", () => {
    const room = roomView(lane([]), "agt_ada", [
      { agentId: "agt_ben", sessionId: "s_ben", window: lane([tool("b1", 1), tool("b2", 2)]) },
      { agentId: "agt_cleo", sessionId: "s_cleo", window: lane([tool("c1", 3), tool("c2", 4)]) },
    ]);
    const items = room.window.items;
    const marks = items.map((item, index) =>
      rowMarks(items, index, new Set(), room.changes.has(item.itemId)),
    );
    expect(marks.map((mark) => [mark?.["data-follows"], mark?.["data-speaks"]])).toEqual([
      [undefined, "true"],
      ["tool_activity", undefined],
      ["tool_activity", "true"],
      ["tool_activity", undefined],
    ]);
    expect(rowMarks(items, items.length, new Set(), false)).toBeUndefined();
  });
});
