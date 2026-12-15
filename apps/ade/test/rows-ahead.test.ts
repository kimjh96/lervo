import type { ConversationItem } from "@lervo/session-host-contract";
import type { Virtualizer } from "@tanstack/react-virtual";
import { describe, expect, it } from "vitest";

import { rowsAhead } from "../src/features/conversation/view/rows-ahead";
import type { RowsInView } from "../src/features/conversation/view/rows-in-view";

function said(position: number, text = ""): ConversationItem {
  return {
    kind: "agent_message",
    itemId: `a${String(position)}`,
    createdAtMs: position,
    state: "completed",
    text,
  };
}

/** `count` items counted from the conversation's end, as the list counts them: item 0 is the newest. */
const items = (count: number) => Array.from({ length: count }, (_, index) => said(index));

/** The reader's range over `count` rows: rows `startIndex` to `endIndex` in view, two overscan. */
const range = (count: number, startIndex: number, endIndex: number) => ({
  count,
  startIndex,
  endIndex,
  overscan: 2,
});

/** The scroller the rows are watched in. */
const scroller = { role: "log" } as unknown as HTMLDivElement;

/** Rows the browser reports in and around the view, set by each test, and each row it watches. */
function view() {
  const watched: { itemId: string; root: Element | null }[] = [];
  const near = new Set<string>();
  const inView: RowsInView = {
    watch: (_element, itemId, root) => watched.push({ itemId, root }),
    ids: () => near,
  };
  return { inView, near, watched };
}

/** A list that measures the row at `index` at `height` px, as its resize observer reports it. */
function measure(ahead: ReturnType<typeof rowsAhead>, index: number, height = 40) {
  const element = { dataset: { index: String(index) } } as unknown as Element;
  const list = {
    indexFromElement: () => index,
    scrollElement: scroller,
  } as unknown as Virtualizer<HTMLDivElement, Element>;
  const entry = { borderBoxSize: [{ blockSize: height }] } as unknown as ResizeObserverEntry;
  return ahead.measureElement(element, entry, list);
}

describe("rows laid out ahead of the reader", () => {
  it("renders every row below the reader the list has not laid out, nearest the end first", () => {
    const ahead = rowsAhead(view().inView);
    const rows = ahead.rangeExtractor(items(20))(range(20, 12, 15));
    expect(rows).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
  });

  it("leaves rows above the reader to their range, whose height the browser keeps", () => {
    const ahead = rowsAhead(view().inView);
    const rows = ahead.rangeExtractor(items(20))(range(20, 0, 4));
    expect(rows).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("renders only the range once the rows below were laid out", () => {
    const ahead = rowsAhead(view().inView);
    const shown = items(20);
    ahead.rangeExtractor(shown);
    for (let index = 0; index < 20; index += 1) expect(measure(ahead, index, 52.5)).toBe(52.5);
    expect(ahead.rangeExtractor(shown)(range(20, 12, 15))).toEqual([
      10, 11, 12, 13, 14, 15, 16, 17,
    ]);
  });

  it("lays out again a row whose item changed after it was laid out", () => {
    const ahead = rowsAhead(view().inView);
    const shown = items(20);
    ahead.rangeExtractor(shown);
    for (let index = 0; index < 20; index += 1) measure(ahead, index);
    const grown = shown.map((item, index) => (index === 2 ? said(2, "The limit") : item));
    expect(ahead.rangeExtractor(grown)(range(20, 12, 15))).toEqual([
      2, 10, 11, 12, 13, 14, 15, 16, 17,
    ]);
  });

  it("renders a later page's rows as they land below the reader", () => {
    const ahead = rowsAhead(view().inView);
    const shown = items(10);
    ahead.rangeExtractor(shown);
    for (let index = 0; index < 10; index += 1) measure(ahead, index);
    const landed = [...Array.from({ length: 4 }, (_, offset) => said(10 + offset)), ...shown];
    expect(ahead.rangeExtractor(landed)(range(14, 7, 10))).toEqual([
      0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
  });

  it("keeps the rows the browser shows when a later page lands below them and the range lies elsewhere", () => {
    const { inView, near } = view();
    const ahead = rowsAhead(inView);
    const shown = items(30);
    ahead.rangeExtractor(shown);
    for (let index = 0; index < 30; index += 1) measure(ahead, index);
    for (const index of [20, 21, 22, 23]) near.add(`a${String(index)}`);
    // Ten items land below the reader, and the virtualizer chooses a range at the view's old
    // distance from the end before it hears the distance the browser kept.
    const landed = [...Array.from({ length: 10 }, (_, offset) => said(30 + offset)), ...shown];
    expect(ahead.rangeExtractor(landed)(range(40, 20, 23))).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 18, 19, 20, 21, 22, 23, 24, 25, 30, 31, 32, 33,
    ]);
  });

  it("keeps the rows the browser shows when the window drops items below them", () => {
    const { inView, near } = view();
    const ahead = rowsAhead(inView);
    const shown = items(30);
    ahead.rangeExtractor(shown);
    for (let index = 0; index < 30; index += 1) measure(ahead, index);
    for (const index of [20, 21, 22, 23]) near.add(`a${String(index)}`);
    expect(ahead.rangeExtractor(shown.slice(10))(range(20, 17, 19))).toEqual([
      10, 11, 12, 13, 15, 16, 17, 18, 19,
    ]);
  });

  it("leaves out a row the browser shows once the window no longer holds its item", () => {
    const { inView, near } = view();
    const ahead = rowsAhead(inView);
    const shown = items(30);
    ahead.rangeExtractor(shown);
    for (let index = 0; index < 30; index += 1) measure(ahead, index);
    for (const index of [20, 21, 22, 23]) near.add(`a${String(index)}`);
    expect(ahead.rangeExtractor(items(10))(range(10, 0, 3))).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("watches each measured row in the scroller with its item", () => {
    const { inView, watched } = view();
    const ahead = rowsAhead(inView);
    ahead.rangeExtractor(items(3));
    measure(ahead, 1);
    measure(ahead, 2);
    expect(watched).toEqual([
      { itemId: "a1", root: scroller },
      { itemId: "a2", root: scroller },
    ]);
  });
});
