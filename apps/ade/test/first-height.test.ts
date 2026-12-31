import type { VirtualItem, Virtualizer } from "@tanstack/react-virtual";
import { describe, expect, it, vi } from "vitest";

import {
  isNewHeight,
  judgeChange,
  judgeHeight,
} from "../src/features/conversation/view/conversation-list/first-height";

/** The rows that open their space now. */
const opening = vi.hoisted(() => new Set<Element>());
vi.mock("@lervo/ui", () => ({ movesItsSpace: (element: Element) => opening.has(element) }));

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

describe("a height the browser tells", () => {
  const given = (room: number, measured?: number) =>
    ({
      options: { getItemKey: () => "row" },
      indexFromElement: () => 0,
      itemSizeCache: new Map(measured === undefined ? [] : [["row", measured]]),
      measurementsCache: [{ size: room }],
    }) as unknown as List;

  it("is no new one when the row mounts at the height it had room for", () => {
    expect(isNewHeight(given(42.1875), row, 42.1875)).toBe(false);
    expect(isNewHeight(given(42.1875), row, 60)).toBe(true);
  });

  it("is counted from the height measured last, also before the list is laid out with it", () => {
    expect(isNewHeight(given(42, 60), row, 60)).toBe(false);
    expect(isNewHeight(given(42, 60), row, 42)).toBe(true);
  });
});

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

  it("never counts from the room for a row that opens its space where the reader sees it", () => {
    const list = listAt(1000);
    opening.add(row);
    judgeHeight(list, row);
    opening.clear();
    expect(list.shouldAdjustScrollPositionOnItemSizeChange).toBeUndefined();
  });

  it("leaves a later height to the virtualizer's own rule", () => {
    const list = listAt(1000);
    judgeHeight(list, row);
    list.itemSizeCache.set("row", 40);
    judgeHeight(list, row);
    expect(list.shouldAdjustScrollPositionOnItemSizeChange).toBeUndefined();
  });
});

describe("the height of a row that a commit changed", () => {
  it("counts from the view's own top when the change stands over the row's words", () => {
    const list = listAt(1000, ["row"]);
    judgeChange(list, true);
    expect(movesReader(list, 999)).toBe(true);
    expect(movesReader(list, 1000)).toBe(false);
  });

  it("keeps the virtualizer's own rule for any other change", () => {
    const list = listAt(1000, ["row"]);
    judgeChange(list, true);
    judgeChange(list, false);
    expect(list.shouldAdjustScrollPositionOnItemSizeChange).toBeUndefined();
  });
});
