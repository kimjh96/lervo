import type { Virtualizer } from "@tanstack/react-virtual";
import { describe, expect, it } from "vitest";

import { exactRowHeight, measureRenderedRows } from "../src/features/conversation/view/row-height";

/**
 * A row whose layout gives it `height` and counts each read, while its transformed bounding rect
 * stands `rect` tall, as rows far down a long list do on Linux WebKit.
 */
function laidOut(height: number, rect: number, onRead: () => void, extra: object = {}): Element {
  const element = {
    ...extra,
    getBoundingClientRect: () => ({ height: rect }) as DOMRect,
    ownerDocument: {
      defaultView: {
        getComputedStyle: (of: Element) => {
          if (of !== element) throw new Error("read another element's style");
          onRead();
          return { height: `${String(height)}px` } as CSSStyleDeclaration;
        },
      },
    },
  } as unknown as Element;
  return element;
}

/** A row whose layout reads `height` and counts each read. */
function row(height: number, rect = height) {
  const reads = { count: 0 };
  const element = laidOut(height, rect, () => {
    reads.count += 1;
  });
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

  it("reads a row not yet measured from its layout, never its transformed rect", () => {
    const { element } = row(93.9375, 93.90625);
    expect(exactRowHeight(element, undefined, list(undefined))).toBe(93.9375);
  });
});

/** A rendered row the list knows by `key` at `index`, whose box stands `height` tall. */
interface Rendered {
  key: string;
  index: number;
  height: number;
  /** Its transformed bounding rect's height, when that differs from its layout's. */
  rect?: number;
  measured: number | undefined;
  connected?: boolean;
}

/** A virtualizer rendering `rows`, which logs each box read and each resize in their order. */
function rendered(rows: Rendered[]) {
  const steps: string[] = [];
  const indexOf = new Map<Element, number>();
  const measures = new Map<Element, () => number>();
  const elementsCache = new Map<string, Element>();
  for (const one of rows) {
    const element = laidOut(
      one.height,
      one.rect ?? one.height,
      () => steps.push(`read ${one.key}`),
      { isConnected: one.connected ?? true },
    );
    indexOf.set(element, one.index);
    measures.set(element, () => {
      steps.push(`measure ${one.key}`);
      return one.height;
    });
    elementsCache.set(one.key, element);
  }
  const itemSizeCache = new Map(
    rows.flatMap((one) => (one.measured === undefined ? [] : [[one.key, one.measured] as const])),
  );
  const list = {
    elementsCache,
    itemSizeCache,
    indexFromElement: (element: Element) => indexOf.get(element),
    // The virtualizer's own measure, which notes a row as laid out and watches it.
    options: { measureElement: (element: Element) => measures.get(element)?.() },
    resizeItem: (index: number, size: number) => {
      steps.push(`resize ${String(index)} to ${String(size)}`);
    },
  } as unknown as Virtualizer<HTMLDivElement, Element>;
  return { list, steps };
}

describe("the rows a commit rendered", () => {
  it("brings the list each row whose height changed or was never measured, and only those", () => {
    const { list, steps } = rendered([
      { key: "a1090", index: 0, height: 191.2, measured: 177.2 },
      { key: "a1091", index: 1, height: 44.64, measured: 44.64 },
      { key: "a1092", index: 2, height: 30, measured: undefined },
    ]);
    measureRenderedRows(list);
    expect(steps.filter((step) => step.startsWith("resize"))).toEqual([
      "resize 0 to 191.2",
      "resize 2 to 30",
    ]);
  });

  it("reads every row's height before it brings the list any", () => {
    const { list, steps } = rendered([
      { key: "a1", index: 0, height: 60, measured: 50 },
      { key: "a2", index: 1, height: 70, measured: 50 },
    ]);
    measureRenderedRows(list);
    expect(steps).toEqual(["read a1", "read a2", "resize 0 to 60", "resize 1 to 70"]);
  });

  it("keeps a row whose transformed rect rounds its height but whose layout did not change", () => {
    const { list, steps } = rendered([
      { key: "a2990", index: 0, height: 93.9375, rect: 93.90625, measured: 93.9375 },
      { key: "a2991", index: 1, height: 44.625, rect: 44.65625, measured: 44.625 },
    ]);
    measureRenderedRows(list);
    expect(steps.filter((step) => step.startsWith("resize"))).toEqual([]);
  });

  it("leaves a row that has left the page unread", () => {
    const { list, steps } = rendered([
      { key: "gone", index: 0, height: 60, measured: 50, connected: false },
    ]);
    measureRenderedRows(list);
    expect(steps).toEqual([]);
  });

  it("measures a row that mounted unmeasured through the virtualizer's own measure", () => {
    // pli_39f42f88: rows that mounted while the reader scrolled kept their 318 px estimates
    // against 191.2 px in the layout until React stopped at its update depth (error #185).
    const { list, steps } = rendered([
      { key: "new", index: 1, height: 191.2, measured: undefined },
    ]);
    measureRenderedRows(list);
    expect(steps).toEqual(["measure new", "resize 1 to 191.2"]);
  });
});
