import type { Range, VirtualItem, Virtualizer } from "@tanstack/react-virtual";
import { describe, expect, it } from "vitest";

import {
  gapAbove,
  measuredBelow,
  type RowKey,
} from "../src/features/conversation/view/measured-below";

const range = (startIndex: number, endIndex: number): Range => ({
  startIndex,
  endIndex,
  overscan: 0,
  count: 400,
});

function list(isScrolling: boolean) {
  const virtualizer = {
    isScrolling,
    options: { getItemKey: (at: number) => `r${at}` },
  } as unknown as Virtualizer<HTMLDivElement, Element>;
  return { current: virtualizer };
}

const row = (index: number, start: number, size: number): VirtualItem => ({
  key: `r${index}`,
  index,
  start,
  end: start + size,
  size,
  lane: 0,
});

describe("measuredBelow", () => {
  it("mounts the rows not yet measured below the view, nearest first and bounded", () => {
    const measured = { current: new Set<RowKey>(["r298"]) };
    const rows = measuredBelow(list(false), measured)(range(300, 302));
    expect(rows.slice(-3)).toEqual([300, 301, 302]);
    expect(rows).not.toContain(298);
    expect(rows).toContain(299);
    expect(rows).toHaveLength(48 + 3);
    expect(rows[0]).toBe(251);
  });

  it("mounts only the view's rows while the reader scrolls, or once every row below is measured", () => {
    const none = { current: new Set<RowKey>() };
    expect(measuredBelow(list(true), none)(range(10, 12))).toEqual([10, 11, 12]);
    const all = { current: new Set<RowKey>(["r0", "r1"]) };
    expect(measuredBelow(list(false), all)(range(2, 3))).toEqual([2, 3]);
    expect(measuredBelow({ current: null }, none)(range(2, 3))).toEqual([2, 3]);
  });
});

describe("gapAbove", () => {
  it("is the room of the rows not mounted between a row and the next older one", () => {
    const rows = [row(10, 0, 40), row(11, 40, 20), row(20, 300, 10)];
    expect(gapAbove(rows, 0)).toBe(0);
    expect(gapAbove(rows, 1)).toBe(240);
    expect(gapAbove(rows, 2)).toBe(0);
  });
});
