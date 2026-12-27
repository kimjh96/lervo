import type { VirtualItem, Virtualizer } from "@tanstack/react-virtual";
import { describe, expect, it } from "vitest";

import { judgeHeight } from "../src/features/conversation/view/conversation-list/first-height";

type List = Virtualizer<HTMLDivElement, Element>;

const ROOM = 62;
const row = {} as Element;

/** A list whose reader stands at `offset`, with the start room above its first row. */
const listAt = (offset: number, measured: readonly string[] = []) =>
  ({
    options: { paddingStart: ROOM, getItemKey: () => "row" },
    indexFromElement: () => 0,
    itemSizeCache: new Map(measured.map((key) => [key, 40])),
    scrollOffset: offset,
  }) as unknown as List;

const movesReader = (list: List, start: number) =>
  list.shouldAdjustScrollPositionOnItemSizeChange?.({ start } as VirtualItem, -10, list);

describe("a row's first height", () => {
  it("moves the reader's place when the row starts in the room above their first row", () => {
    const list = listAt(1000);
    judgeHeight(list, row);
    expect(movesReader(list, 900)).toBe(true);
    expect(movesReader(list, 1000 + ROOM - 1)).toBe(true);
  });

  it("leaves it when the row starts where their rows do, or below", () => {
    const list = listAt(1000);
    judgeHeight(list, row);
    expect(movesReader(list, 1000 + ROOM)).toBe(false);
  });

  it("leaves a later height to the virtualizer's own rule", () => {
    const list = listAt(1000);
    judgeHeight(list, row);
    list.itemSizeCache.set("row", 40);
    judgeHeight(list, row);
    expect(list.shouldAdjustScrollPositionOnItemSizeChange).toBeUndefined();
  });
});
