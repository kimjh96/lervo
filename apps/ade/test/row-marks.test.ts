import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import {
  changedOverWords,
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
  // `turns_waiting` goes once it is over, which a row marks; `work_begun` does not.
  const KINDS: Readonly<Record<ConversationItem["kind"], readonly string[]>> = {
    user_message: [""],
    agent_message: [""],
    tool_activity: [""],
    question: [""],
    peer_message: [""],
    lervo_notice: ["turns_waiting", "work_begun"],
  };
  const each = Object.entries(KINDS).flatMap(([kind, codes]) =>
    codes.map((code) => ({ kind, code })),
  );
  const item = (itemId: string, of: (typeof each)[number]) =>
    ({ ...of, itemId, createdAtMs: 0, state: "complete" }) as ConversationItem;

  it("is another one for every mix of kinds, marks, and speaker line", () => {
    const mixes = new Set<string>();
    const rooms = new Set<number>();
    for (const before of [undefined, ...each])
      for (const own of each)
        for (const over of [NONE, new Set(["row"])])
          for (const changes of [NONE, new Set(["row"])]) {
            const items = [...(before ? [item("before", before)] : []), item("row", own)];
            const at = items.length - 1;
            mixes.add(JSON.stringify([rowMarks(items, at, over), changes.has("row")]));
            rooms.add(rowRoom(items, at, over, changes));
          }
    // Nothing or one of 6 kinds before, 7 rows, over or not, and named or not.
    expect(mixes.size).toBe(7 * 7 * 2 * 2);
    expect(rooms.size).toBe(mixes.size);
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

describe("a change over a row's words", () => {
  const items = [message("ask", "user_message"), message("reply")];
  const shows = (of: ConversationItem[], over = NONE, names = NONE, width = 700) =>
    rowRooms(of, over, names, width).shows(1);
  const was = shows(items);

  it("is a speaker line, or the room under another kind of row", () => {
    expect(changedOverWords(was, shows(items, NONE, new Set(["reply"])))).toBe(true);
    expect(changedOverWords(was, shows([message("one"), message("reply")]))).toBe(true);
  });

  it("is no change at all, nor one of the view's width or of the row itself", () => {
    expect(changedOverWords(was, was)).toBe(false);
    expect(changedOverWords(was, shows(items, NONE, NONE, 640))).toBe(false);
    expect(
      changedOverWords(
        was,
        shows([message("ask", "user_message"), message("reply", "user_message")]),
      ),
    ).toBe(false);
  });
});
