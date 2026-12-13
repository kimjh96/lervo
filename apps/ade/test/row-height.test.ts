import type { Virtualizer } from "@tanstack/react-virtual";
import { describe, expect, it } from "vitest";

import { exactRowHeight, measureRenderedRows } from "../src/features/conversation/view/row-height";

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

/** A rendered row the list knows by `key` at `index`, whose box stands `height` tall. */
interface Rendered {
  key: string;
  index: number;
  height: number;
  measured: number | undefined;
  connected?: boolean;
}

/** A virtualizer rendering `rows`, which logs each box read and each resize in their order. */
function rendered(rows: Rendered[]) {
  const steps: string[] = [];
  const indexOf = new Map<Element, number>();
  const elementsCache = new Map<string, Element>();
  for (const one of rows) {
    const element = {
      isConnected: one.connected ?? true,
      getBoundingClientRect: () => {
        steps.push(`read ${one.key}`);
        return { height: one.height } as DOMRect;
      },
    } as unknown as Element;
    indexOf.set(element, one.index);
    elementsCache.set(one.key, element);
  }
  const itemSizeCache = new Map(
    rows.flatMap((one) => (one.measured === undefined ? [] : [[one.key, one.measured] as const])),
  );
  const list = {
    elementsCache,
    itemSizeCache,
    indexFromElement: (element: Element) => indexOf.get(element),
    resizeItem: (index: number, size: number) => {
      steps.push(`resize ${String(index)} to ${String(size)}`);
    },
  } as unknown as Virtualizer<HTMLDivElement, Element>;
  return { list, steps };
}

describe("the rows a commit rendered", () => {
  it("brings the list each measured row whose height changed, and only those", () => {
    const { list, steps } = rendered([
      { key: "a1090", index: 0, height: 191.2, measured: 177.2 },
      { key: "a1091", index: 1, height: 44.64, measured: 44.64 },
      { key: "a1092", index: 2, height: 30, measured: undefined },
    ]);
    measureRenderedRows(list);
    expect(steps.filter((step) => step.startsWith("resize"))).toEqual(["resize 0 to 191.2"]);
  });

  it("reads every row's height before it brings the list any", () => {
    const { list, steps } = rendered([
      { key: "a1", index: 0, height: 60, measured: 50 },
      { key: "a2", index: 1, height: 70, measured: 50 },
    ]);
    measureRenderedRows(list);
    expect(steps).toEqual(["read a1", "read a2", "resize 0 to 60", "resize 1 to 70"]);
  });

  it("leaves a row that has left the page, and a row not yet measured, unread", () => {
    const { list, steps } = rendered([
      { key: "gone", index: 0, height: 60, measured: 50, connected: false },
      { key: "new", index: 1, height: 70, measured: undefined },
    ]);
    measureRenderedRows(list);
    expect(steps).toEqual([]);
  });
});
