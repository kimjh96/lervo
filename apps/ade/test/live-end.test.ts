import { describe, expect, it } from "vitest";

import { readersScroll, standsAtEnd } from "../src/features/conversation/view/live-end";

/** Where a 600 px view of a 1,000 px conversation scrolls to at its end. */
const END = 400;

describe("standsAtEnd", () => {
  it("counts a scroll past the end as the end, not as a scroll up", () => {
    expect(standsAtEnd(END + 36, END)).toBe(true);
  });

  it("keeps a fractional rest at the end at the end", () => {
    expect(standsAtEnd(END - 0.5, END)).toBe(true);
    expect(standsAtEnd(END, END)).toBe(true);
  });

  it("counts a scroll up of more than 4 px as leaving the end", () => {
    expect(standsAtEnd(END - 4, END)).toBe(true);
    expect(standsAtEnd(END - 5, END)).toBe(false);
    expect(standsAtEnd(END - 120, END)).toBe(false);
  });

  it("counts a conversation shorter than its view as standing at its end", () => {
    expect(standsAtEnd(0, 0)).toBe(true);
  });
});

describe("readersScroll", () => {
  /** A 600 px view at the end of a 1,000 px conversation, whose list writes distances. */
  const atEnd = () => {
    const element = { scrollTop: END, clientHeight: 600, scrollHeight: END + 600 };
    const list = { scrollElement: element };
    const reader = readersScroll();
    type Write = Parameters<typeof reader.writes>[0];
    const write = reader.writes((distance) => (element.scrollTop += distance));
    reader.standsAt(element.scrollTop);
    return {
      element,
      write: (distance: number) => write(distance, {}, list as Parameters<Write>[2]),
      wentUp: () => reader.wentUp(element as HTMLElement),
    };
  };

  it("counts one pixel up as the reader's", () => {
    const { element, wentUp } = atEnd();
    expect(wentUp()).toBe(false);
    element.scrollTop -= 1;
    expect(wentUp()).toBe(true);
  });

  it("counts no move the list wrote, and keeps the reader's across it", () => {
    const { element, write, wentUp } = atEnd();
    write(-30);
    expect(wentUp()).toBe(false);
    element.scrollTop -= 1;
    write(24);
    expect(wentUp()).toBe(true);
  });

  it("counts a view held at the end of a list that became shorter as no scroll up", () => {
    const { element, wentUp } = atEnd();
    element.scrollHeight -= 50;
    element.scrollTop -= 50;
    expect(wentUp()).toBe(false);
  });
});
