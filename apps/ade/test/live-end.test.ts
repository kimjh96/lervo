import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readersScroll, standsAtEnd } from "../src/features/conversation/view/live-end";

/** The callbacks waiting for the next frame. */
let frames: FrameRequestCallback[] = [];
const nextFrame = () => {
  const due = frames;
  frames = [];
  for (const run of due) run(0);
};
beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
});
afterEach(() => vi.unstubAllGlobals());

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
      hear: () => reader.heard(element as HTMLElement),
      turnUp: (scrollsList: () => boolean = () => true) => reader.turnedUp(scrollsList),
      wentUp: () => reader.wentUp(element as HTMLElement),
      place: () => reader.placeOf(element as HTMLElement),
      /** The list grows by `by` px and is written to its new end. */
      follow: (by: number) => {
        element.scrollHeight += by;
        write(by, {}, list as Parameters<Write>[2]);
      },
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

  it("counts a view held at a shorter list's end as no scroll up once the list grows again", () => {
    const { element, write, wentUp } = atEnd();
    element.scrollHeight -= 2;
    element.scrollTop -= 2;
    // The list writes itself to that end, which moves nothing, and a row arrives before the next.
    write(0);
    element.scrollHeight += 66;
    expect(wentUp()).toBe(false);
    element.scrollTop -= 1;
    expect(wentUp()).toBe(true);
  });

  it("takes a place told from before the list's write as the list's, in the frames it can come", () => {
    const { element, follow, wentUp, place } = atEnd();
    follow(34);
    nextFrame();
    nextFrame();
    element.scrollTop = END;
    expect(wentUp()).toBe(false);
    expect(place()).toBe(END + 34);
  });

  it("knows each place of several writes in one frame", () => {
    const { element, follow, wentUp } = atEnd();
    follow(12);
    follow(16);
    element.scrollTop = END;
    expect(wentUp()).toBe(false);
    element.scrollTop = END + 12;
    expect(wentUp()).toBe(false);
  });

  it("knows the place from before a list that became shorter and then longer", () => {
    const { element, follow, wentUp } = atEnd();
    element.scrollHeight -= 4;
    element.scrollTop -= 4;
    follow(45);
    element.scrollTop = END;
    expect(wentUp()).toBe(false);
  });

  it("counts a scroll up right after a write as the reader's, from the first pixel", () => {
    const { element, follow, wentUp, place } = atEnd();
    follow(34);
    element.scrollTop -= 1;
    expect(wentUp()).toBe(true);
    expect(place()).toBe(END + 33);
  });

  it("moves the view from where it stands by a write made while an old place is told", () => {
    const { element, follow, wentUp, place } = atEnd();
    follow(34);
    element.scrollTop = END;
    // The write goes by distance from the place told, and ends at the new end.
    follow(40);
    element.scrollTop = END + 40;
    expect(place()).toBe(END + 40);
    expect(wentUp()).toBe(false);
  });

  it("takes a place told late within the end's own reach as the list's too", () => {
    const { element, follow, wentUp } = atEnd();
    follow(3);
    element.scrollTop = END;
    expect(wentUp()).toBe(false);
  });

  /** How many frames an old place can be told in, since the view left it or a scroll told it. */
  const TOLD = 4;

  it("takes a place the view was moved from as the reader's once those frames have passed", () => {
    const { element, follow, wentUp } = atEnd();
    follow(34);
    element.scrollTop = END;
    for (let passed = 1; passed < TOLD; passed += 1) nextFrame();
    expect(wentUp()).toBe(false);
    nextFrame();
    expect(wentUp()).toBe(true);
  });

  it("takes a place the view was moved from as the reader's once the wheel turned up", () => {
    const { element, follow, turnUp, wentUp, place } = atEnd();
    follow(34);
    turnUp();
    element.scrollTop = END;
    expect(wentUp()).toBe(true);
    expect(place()).toBe(END);
  });

  it("reads past the places of the list's moves after the wheel turned up", () => {
    const { element, follow, turnUp, wentUp } = atEnd();
    turnUp();
    follow(34);
    element.scrollTop = END;
    expect(wentUp()).toBe(false);
  });

  it("reads past a place it was moved from after a wheel that a block inside the list took", () => {
    const { element, follow, turnUp, wentUp, place } = atEnd();
    follow(34);
    turnUp(() => false);
    element.scrollTop = END;
    expect(wentUp()).toBe(false);
    expect(place()).toBe(END + 34);
  });

  it("asks whose a wheel is only while an old place could be told", () => {
    const { follow, turnUp } = atEnd();
    for (let passed = 0; passed < TOLD; passed += 1) nextFrame();
    const scrollsList = vi.fn(() => true);
    turnUp(scrollsList);
    expect(scrollsList).not.toHaveBeenCalled();
    follow(34);
    turnUp(scrollsList);
    expect(scrollsList).toHaveBeenCalledOnce();
  });

  it("counts those frames again from a scroll that still tells the old place", () => {
    const { element, follow, hear, wentUp } = atEnd();
    follow(34);
    element.scrollTop = END;
    for (let passed = 1; passed < TOLD; passed += 1) nextFrame();
    hear();
    for (let passed = 1; passed < TOLD; passed += 1) nextFrame();
    expect(wentUp()).toBe(false);
    nextFrame();
    expect(wentUp()).toBe(true);
  });
});
