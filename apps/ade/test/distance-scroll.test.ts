import type { Virtualizer } from "@tanstack/react-virtual";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { distanceScroll } from "../src/features/conversation/view/conversation-list/distance-scroll";
import { endRest } from "../src/features/conversation/view/conversation-list/end-rest";

type List = Virtualizer<HTMLDivElement, Element>;

const VIEW = 900;
/** The display's own scale, which `resolution` tells without the page's zoom. */
const DISPLAY_SCALE = 2;
const windowZoomedTo = (zoom: number) => ({
  setTimeout: globalThis.setTimeout.bind(globalThis),
  clearTimeout: globalThis.clearTimeout.bind(globalThis),
  devicePixelRatio: DISPLAY_SCALE * zoom,
  matchMedia: (query: string) => ({ matches: query === `(resolution: ${DISPLAY_SCALE}dppx)` }),
});
/** How far the element scrolls, until a test makes it shorter. */
const END = 200_000;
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

/**
 * An element WebKit scrolls on its own thread: the page knows `told`, and it stands `at`. That thread
 * takes a place in the page's pixels and a distance in the window's, `zoom` of them to one. Until it
 * is `known` the element, it counts a distance from the element's start.
 */
function scrolledList(told: number, at = told, zoom = 1, known = true) {
  const element = Object.assign(new EventTarget(), {
    scrollTop: told,
    clientHeight: VIEW,
    scrollHeight: END + VIEW,
    scrollTo: ({ top }: { top: number }) => (place = top),
    scrollBy: ({ top }: { top: number }) => (place = (known ? place : 0) + top / zoom),
  });
  let place = at;
  const list = {
    scrollElement: element,
    scrollOffset: told,
    targetWindow: windowZoomedTo(zoom),
    options: { isScrollingResetDelay: 150, horizontal: false, useScrollendEvent: false },
  } as unknown as List;
  const doubts: (number | null)[] = [];
  const scroll = distanceScroll(
    (told) => doubts.push(told),
    () => known,
    endRest(),
  );
  const heard: number[] = [];
  const observe = () =>
    scroll.observeElementOffset(list, (offset) => {
      list.scrollOffset = offset;
      heard.push(offset);
    });
  let stop = observe();
  return {
    /** As the list writes a row's change of height: from the place it keeps, which it then moves. */
    adjust: (by: number) => {
      const kept = list.scrollOffset ?? 0;
      scroll.scrollToFn(kept, { adjustments: by }, list);
      list.scrollOffset = kept + by;
    },
    write: (offset: number, adjustments = 0) => scroll.scrollToFn(offset, { adjustments }, list),
    tell: (offset: number) => {
      element.scrollTop = offset;
      element.dispatchEvent(new Event("scroll"));
    },
    /** The page reads where the element stands, as after a write in the same frame. */
    read: () => (element.scrollTop = place),
    endAt: (end: number) => (element.scrollHeight = end + VIEW),
    /** The browser holds the element at its end, short of what was written. */
    holdAt: (end: number) => (place = end),
    /** The list lets go of the element and takes it again, knowing where it stands by then. */
    attachAgain: () => {
      stop?.();
      element.scrollTop = place;
      list.scrollOffset = place;
      stop = observe();
    },
    place: () => place,
    heard,
    doubts,
    stop: () => stop?.(),
  };
}

it("keeps the wheel the page has not seen yet when the list writes its scroll", () => {
  const list = scrolledList(1_000, 980);
  list.write(1_000, 600);
  expect(list.place()).toBe(1_580);
  list.stop();
});

it.each([0.8, 1.2, 1.4, 2])("stands where the list writes in a window zoomed to %s", (zoom) => {
  const list = scrolledList(1_000, 1_000, zoom);
  list.write(6_691);
  expect(list.place()).toBe(6_691);
  list.read();
  list.write(6_691, 26);
  expect(list.place()).toBe(6_717);
  list.stop();
});

it("stands where the list writes before the thread that scrolls has the element", () => {
  const list = scrolledList(588, 588, 1, false);
  list.write(588, 227);
  expect(list.place()).toBe(815);
  list.stop();
});

it("reads a place told from before a write with the distance still to come", () => {
  const list = scrolledList(119);
  list.write(6_691);
  list.tell(6_691);
  nextFrame();
  list.tell(130);
  nextFrame();
  list.tell(6_758);
  expect(list.heard).toEqual([6_691, 6_702, 6_758]);
  list.stop();
});

it("writes again from the place the element comes to, not from the one told before the write", () => {
  const list = scrolledList(119);
  list.write(6_691);
  list.tell(130);
  list.write(6_802);
  expect(list.place()).toBe(6_791);
  list.stop();
});

it("reads a place told from before two writes with both distances still to come", () => {
  const list = scrolledList(119);
  list.write(6_691);
  list.write(20_000);
  list.tell(130);
  list.tell(6_702);
  list.tell(20_011);
  expect(list.heard).toEqual([20_011, 20_011, 20_011]);
  list.stop();
});

it("writes a third time from where the writes before it end", () => {
  const list = scrolledList(119);
  list.write(6_691);
  list.tell(130);
  list.write(20_000);
  list.tell(130);
  list.write(20_500);
  expect(list.place()).toBe(20_489);
  list.stop();
});

it("reads the place that corrections after a far write came to as told", () => {
  const list = scrolledList(1_000);
  list.write(2_000);
  list.tell(2_000);
  list.adjust(-600);
  // Nearer now to where the far write began than to where it ended, with no scroll heard since.
  list.read();
  list.adjust(-10);
  expect(list.place()).toBe(1_390);
  list.tell(1_390);
  expect(list.heard).toEqual([2_000, 1_390]);
  list.stop();
});

it("reads a place told from before a far write with the corrections after it still to come", () => {
  const list = scrolledList(1_000);
  list.write(20_000);
  list.tell(20_000);
  list.adjust(-600);
  list.tell(1_010);
  expect(list.heard).toEqual([20_000, 19_410]);
  list.stop();
});

it("counts a correction from the end the browser held a far write at", () => {
  const list = scrolledList(1_000);
  list.write(2_000);
  list.endAt(1_700);
  list.holdAt(1_700);
  list.tell(1_700);
  list.adjust(-410);
  list.tell(1_290);
  expect(list.heard).toEqual([1_700, 1_290]);
  list.stop();
});

it("takes the end of a list that became shorter than the write as told", () => {
  const list = scrolledList(0);
  list.write(166_000);
  list.endAt(82_262);
  list.tell(82_262);
  expect(list.heard).toEqual([82_262]);
  list.write(82_000);
  expect(list.place()).toBe(165_738);
  list.stop();
});

it("writes the rest of a write the end cut off once the list is longer", () => {
  const list = scrolledList(4_258);
  list.endAt(4_282);
  list.write(8_937);
  list.holdAt(4_282);
  list.tell(4_282);
  list.endAt(8_937);
  list.write(8_937);
  expect(list.place()).toBe(8_937);
  expect(list.heard).toEqual([4_282]);
  list.stop();
});

it("takes a place at the end of a write to a part of a pixel as told", () => {
  // The list became shorter, so the place from before the write counts as the end too.
  const list = scrolledList(100_000);
  list.write(79_999.6);
  list.endAt(80_000);
  list.tell(80_000);
  expect(list.heard).toEqual([80_000]);
  list.stop();
});

/** The view grew at the end: the browser holds it at 43,473, and a wheel has taken it up 34. */
function grownAtTheEnd() {
  const list = scrolledList(43_600, 43_439);
  list.endAt(43_473);
  return list;
}

it.each([
  { what: "the new end", offset: 43_473, adjustments: 0, place: 43_439 },
  { what: "the place told", offset: 43_600, adjustments: 0, place: 43_439 },
  { what: "a row above that got shorter", offset: 43_600, adjustments: -23, place: 43_416 },
  { what: "a row above that got taller", offset: 43_600, adjustments: 20, place: 43_459 },
])(
  "keeps the reader's place past the end when the list writes $what",
  ({ offset, adjustments, place }) => {
    const list = grownAtTheEnd();
    list.write(offset, adjustments);
    expect(list.place()).toBe(place);
    list.stop();
  },
);

it("takes what was told past the end off every write of the place the list keeps", () => {
  const list = grownAtTheEnd();
  list.adjust(-200);
  list.adjust(-10);
  expect(list.place()).toBe(43_229);
  list.stop();
});

it("takes off what the place told was past the end, though the list grew before the next write", () => {
  const list = grownAtTheEnd();
  list.adjust(-200);
  list.endAt(43_523);
  list.adjust(-10);
  expect(list.place()).toBe(43_229);
  list.stop();
});

it("takes nothing more off once a new place is told", () => {
  const list = grownAtTheEnd();
  list.adjust(-200);
  list.tell(43_239);
  list.adjust(-10);
  expect(list.place()).toBe(43_229);
  list.stop();
});

it("takes nothing more off once the list is attached again", () => {
  const list = grownAtTheEnd();
  list.adjust(-200);
  list.attachAgain();
  list.adjust(-10);
  expect(list.place()).toBe(43_229);
  list.stop();
});

it("keeps a row's growth the element is not tall enough for yet", () => {
  const list = scrolledList(14_810);
  list.endAt(14_810);
  list.adjust(40);
  list.holdAt(14_810);
  list.adjust(-15);
  expect(list.place()).toBe(14_835);
  list.stop();
});

it("tells the list the place past the end as it is", () => {
  const list = grownAtTheEnd();
  list.write(43_473);
  list.tell(43_600);
  expect(list.heard).toEqual([43_600]);
  list.stop();
});

it("takes the old place as told once the write has had its frames", () => {
  const list = scrolledList(119);
  list.write(6_691);
  nextFrame();
  nextFrame();
  list.tell(130);
  expect(list.heard).toEqual([130]);
  list.stop();
});

it("tells the place again as it is once the write has had its frames, with no scroll heard", () => {
  const list = scrolledList(0);
  list.write(2_077);
  list.tell(2_077);
  list.tell(0);
  nextFrame();
  nextFrame();
  expect(list.heard).toEqual([2_077, 2_077]);
  nextFrame();
  expect(list.heard).toEqual([2_077, 2_077, 0]);
  list.stop();
});

it("counts a write as the list does until the place is told again", () => {
  // The reader wheeled back to where the write started, and a commit comes between the two frames.
  const list = scrolledList(500);
  list.write(2_000);
  list.holdAt(500);
  list.tell(500);
  nextFrame();
  nextFrame();
  list.adjust(-62);
  expect(list.place()).toBe(438);
  list.stop();
});

it("counts a write no more after its frames when the list took the element again", () => {
  const list = scrolledList(500);
  list.write(2_000);
  list.holdAt(500);
  list.attachAgain();
  nextFrame();
  nextFrame();
  nextFrame();
  list.adjust(-62);
  expect(list.place()).toBe(438);
  list.stop();
});

it("tells nothing again once the place told was the element's, or the list let go of it", () => {
  const there = scrolledList(0);
  there.write(2_077);
  there.tell(2_077);
  nextFrame();
  nextFrame();
  nextFrame();
  expect(there.heard).toEqual([2_077]);
  there.stop();
  const gone = scrolledList(0);
  gone.write(2_077);
  gone.tell(0);
  gone.stop();
  nextFrame();
  nextFrame();
  nextFrame();
  expect(gone.heard).toEqual([2_077]);
});

it("takes every place as told after a write no farther than the view", () => {
  const list = scrolledList(1_000);
  list.write(1_000 + VIEW);
  list.tell(1_010);
  expect(list.heard).toEqual([1_010]);
  list.stop();
});

it("gives the place told as well while it cannot be told from the one before the write", () => {
  const list = scrolledList(0);
  list.write(2_000);
  list.tell(0);
  list.tell(0);
  expect(list.heard.at(-1)).toBe(2_000);
  expect(list.doubts).toEqual([0]);
  for (let frame = 0; frame < 4; frame += 1) nextFrame();
  expect(list.heard.at(-1)).toBe(0);
  expect(list.doubts).toEqual([0, null]);
  list.stop();
});

it("doubts no place once the page is told the one written", () => {
  const list = scrolledList(0);
  list.write(2_000);
  list.tell(0);
  list.tell(2_000);
  expect(list.doubts).toEqual([0, null]);
  list.stop();
});
