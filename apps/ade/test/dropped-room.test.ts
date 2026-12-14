import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { droppedBelow, droppedRoom } from "../src/features/conversation/view/dropped-room";
import { estimatedRowHeight } from "../src/features/conversation/view/row-estimate";

function said(position: number): ConversationItem {
  return {
    kind: "agent_message",
    itemId: `a${String(position)}`,
    createdAtMs: position,
    state: "completed",
    text: "",
  };
}

/** Items `from` to `to`, oldest first, as a window holds them. */
const span = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, offset) => said(from + offset));

/** Each item's row is as tall as ten times its position, so a sum names the rows in it. */
const tenfold = (item: ConversationItem) => Number(item.itemId.slice(1)) * 10;

describe("rows dropped below the reader", () => {
  it("takes the rows a window no longer holds after its last item, nearest first", () => {
    expect(droppedBelow(span(10, 19), span(5, 16), [], tenfold)).toEqual([
      { itemId: "a17", size: 170 },
      { itemId: "a18", size: 180 },
      { itemId: "a19", size: 190 },
    ]);
  });

  it("keeps the rows dropped before until they come back", () => {
    const before = [
      { itemId: "a17", size: 170 },
      { itemId: "a18", size: 180 },
    ];
    expect(droppedBelow(span(5, 16), span(6, 17), before, tenfold)).toEqual([
      { itemId: "a18", size: 180 },
    ]);
  });

  it("drops nothing new for a window of another place in the conversation", () => {
    expect(droppedBelow(span(10, 19), span(40, 49), [], tenfold)).toEqual([]);
  });
});

describe("the room dropped rows keep", () => {
  it("keeps each dropped row's height, the list's measure before its estimate", () => {
    const room = droppedRoom();
    room.measuredBy((item) => (item.itemId === "a19" ? 64 : undefined));
    expect(room.room(span(10, 19), false)).toBe(0);
    expect(room.room(span(5, 17), true)).toBe(estimatedRowHeight(said(18)) + 64);
  });

  it("gives a row's room back as its later page brings it again", () => {
    const room = droppedRoom();
    room.measuredBy(tenfold);
    room.room(span(10, 19), false);
    expect(room.room(span(5, 16), true)).toBe(170 + 180 + 190);
    expect(room.room(span(6, 18), true)).toBe(190);
    expect(room.room(span(6, 18), true)).toBe(190);
  });

  it("keeps no room once the window reaches the live end", () => {
    const room = droppedRoom();
    room.measuredBy(tenfold);
    room.room(span(10, 19), false);
    room.room(span(5, 16), true);
    expect(room.room(span(8, 19), false)).toBe(0);
  });
});
