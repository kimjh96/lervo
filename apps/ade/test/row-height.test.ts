import type { Virtualizer } from "@tanstack/react-virtual";
import { describe, expect, it } from "vitest";

import { exactRowHeight } from "../src/features/conversation/view/row-height";

/** A row whose layout reads `height` and counts each read. */
function row(height: number) {
  const reads = { count: 0 };
  const element = {
    getBoundingClientRect: () => {
      reads.count += 1;
      return { height } as DOMRect;
    },
  } as unknown as Element;
  return { element, reads };
}

/** A virtualizer that has measured `measured` for the row's key, or nothing. */
const list = (measured: number | undefined) =>
  ({
    itemSizeCache: new Map(measured === undefined ? [] : [["row", measured]]),
    options: { getItemKey: () => "row" },
    indexFromElement: () => 0,
  }) as unknown as Virtualizer<HTMLDivElement, Element>;

const resized = (blockSize: number) =>
  ({ borderBoxSize: [{ blockSize, inlineSize: 600 }] }) as unknown as ResizeObserverEntry;

describe("a conversation row's height", () => {
  it("keeps a resize's border box to the fraction", () => {
    const { element, reads } = row(45);
    expect(exactRowHeight(element, resized(44.64), list(45))).toBe(44.64);
    expect(reads.count).toBe(0);
  });

  it("keeps a measured row's height on a render, without reading its layout", () => {
    const { element, reads } = row(50);
    expect(exactRowHeight(element, undefined, list(44.64))).toBe(44.64);
    expect(reads.count).toBe(0);
  });

  it("reads the box of a row not yet measured, to the fraction", () => {
    const { element, reads } = row(44.64);
    expect(exactRowHeight(element, undefined, list(undefined))).toBe(44.64);
    expect(reads.count).toBe(1);
  });
});
