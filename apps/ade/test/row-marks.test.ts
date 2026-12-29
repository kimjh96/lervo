import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import {
  rowMarks,
  rowRoom,
  rowRooms,
} from "../src/features/conversation/view/conversation-list/row-marks";

const NONE: ReadonlySet<string> = new Set();
const message = (
  itemId: string,
  kind: "agent_message" | "user_message" = "agent_message",
): ConversationItem => ({
  kind,
  itemId,
  createdAtMs: 0,
  state: "complete",
  text: "Done.",
});

describe("rowRoom", () => {
  const items = [message("ask", "user_message"), message("reply"), message("next")];

  it("stays the same while an item lands elsewhere", () => {
    const before = rowRoom(items, 2, NONE, NONE);
    expect(rowRoom([message("first"), ...items, message("last")], 3, NONE, NONE)).toBe(before);
  });

  it("changes when the row comes to name its speaker", () => {
    const before = rowRoom(items, 2, NONE, NONE);
    expect(rowRoom(items, 2, NONE, new Set(["next"]))).not.toBe(before);
    expect(rowRoom(items, 2, NONE, new Set(["reply"]))).toBe(before);
  });

  it("changes when another kind of item lands just before the row", () => {
    const before = rowRoom(items, 2, NONE, NONE);
    const landed = [...items.slice(0, 2), message("aside", "user_message"), ...items.slice(2)];
    expect(rowRoom(landed, 3, NONE, NONE)).not.toBe(before);
  });
});

describe("a row's room", () => {
  const kinds = ["user_message", "agent_message", "tool_activity", "lervo_notice"] as const;
  const item = (itemId: string, kind: (typeof kinds)[number]) =>
    ({
      kind,
      itemId,
      createdAtMs: 0,
      state: "complete",
      code: "turns_waiting",
    }) as ConversationItem;

  it("is another one for every mix of kinds, marks, and speaker line", () => {
    const rooms = new Map<number, string>();
    for (const before of [undefined, ...kinds])
      for (const kind of kinds)
        for (const over of [NONE, new Set(["row"])])
          for (const changes of [NONE, new Set(["row"])]) {
            const items = [...(before ? [item("before", before)] : []), item("row", kind)];
            const mix = JSON.stringify([
              rowMarks(items, items.length - 1, over),
              changes.has("row"),
            ]);
            const room = rowRoom(items, items.length - 1, over, changes);
            expect(rooms.get(room) ?? mix).toBe(mix);
            rooms.set(room, mix);
          }
    expect(rooms.size).toBe(5 * 4 * 2 * 2);
  });
});

describe("rowRooms", () => {
  const items = [message("ask", "user_message"), message("reply"), message("next")];

  it("answers with the same marks while nothing it was given changes", () => {
    const rooms = rowRooms(items, NONE, NONE, 700);
    expect(rooms.marks(1)).toEqual({
      "data-kind": "agent_message",
      "data-follows": "user_message",
    });
    expect(rooms.marks(1)).toBe(rooms.marks(1));
    expect(rooms.marks(items.length)).toBeUndefined();
  });

  it("tells a height taken at one width from the same row's at another", () => {
    const at = (width: number) => rowRooms(items, NONE, NONE, width).shows(2);
    expect(at(700)).toBe(at(700));
    expect(at(640)).not.toBe(at(700));
  });
});
