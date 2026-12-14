import type { ConversationItem } from "@lervo/session-host-contract";
import type { Virtualizer } from "@tanstack/react-virtual";
import { describe, expect, it } from "vitest";

import { rowsAhead } from "../src/features/conversation/view/rows-ahead";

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

/** A list that measures the row at `index` at `height` px, as its resize observer reports it. */
function measure(ahead: ReturnType<typeof rowsAhead>, index: number, height = 40) {
  const element = { dataset: { index: String(index) } } as unknown as Element;
  const list = {
    indexFromElement: () => index,
  } as unknown as Virtualizer<HTMLDivElement, Element>;
  const entry = { borderBoxSize: [{ blockSize: height }] } as unknown as ResizeObserverEntry;
  return ahead.measureElement(element, entry, list);
}

describe("rows laid out ahead of the reader", () => {
  it("renders every row below the reader the list has not laid out, nearest the end first", () => {
    const ahead = rowsAhead();
    const rows = ahead.rangeExtractor(items(20))(range(20, 12, 15));
    expect(rows).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
  });

  it("leaves rows above the reader to their range, whose height the browser keeps", () => {
    const ahead = rowsAhead();
    const rows = ahead.rangeExtractor(items(20))(range(20, 0, 4));
    expect(rows).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("renders only the range once the rows below were laid out", () => {
    const ahead = rowsAhead();
    const shown = items(20);
    ahead.rangeExtractor(shown);
    for (let index = 0; index < 20; index += 1) expect(measure(ahead, index, 52.5)).toBe(52.5);
    expect(ahead.rangeExtractor(shown)(range(20, 12, 15))).toEqual([
      10, 11, 12, 13, 14, 15, 16, 17,
    ]);
  });

  it("lays out again a row whose item changed after it was laid out", () => {
    const ahead = rowsAhead();
    const shown = items(20);
    ahead.rangeExtractor(shown);
    for (let index = 0; index < 20; index += 1) measure(ahead, index);
    const grown = shown.map((item, index) => (index === 2 ? said(2, "The limit") : item));
    expect(ahead.rangeExtractor(grown)(range(20, 12, 15))).toEqual([
      2, 10, 11, 12, 13, 14, 15, 16, 17,
    ]);
  });

  it("renders a later page's rows as they land below the reader", () => {
    const ahead = rowsAhead();
    const shown = items(10);
    ahead.rangeExtractor(shown);
    for (let index = 0; index < 10; index += 1) measure(ahead, index);
    const landed = [...Array.from({ length: 4 }, (_, offset) => said(10 + offset)), ...shown];
    expect(ahead.rangeExtractor(landed)(range(14, 7, 10))).toEqual([
      0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
  });
});
