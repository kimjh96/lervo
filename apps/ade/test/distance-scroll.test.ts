import type { Virtualizer } from "@tanstack/react-virtual";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { distanceScroll } from "../src/features/conversation/view/distance-scroll";

type List = Virtualizer<HTMLDivElement, Element>;

const VIEW = 900;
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

/** An element WebKit scrolls on its own thread: the page knows `told`, and it stands `at`. */
function scrolledList(told: number, at = told) {
  const element = Object.assign(new EventTarget(), {
    scrollTop: told,
    clientHeight: VIEW,
    scrollHeight: END + VIEW,
    scrollTo: ({ top }: { top: number }) => (place = top),
    scrollBy: ({ top }: { top: number }) => (place += top),
  });
  let place = at;
  const list = {
    scrollElement: element,
    targetWindow: globalThis,
    options: { isScrollingResetDelay: 150, horizontal: false, useScrollendEvent: false },
  } as unknown as List;
  const scroll = distanceScroll();
  const heard: number[] = [];
  const stop = scroll.observeElementOffset(list, (offset) => heard.push(offset));
  return {
    write: (offset: number, adjustments = 0) => scroll.scrollToFn(offset, { adjustments }, list),
    tell: (offset: number) => {
      element.scrollTop = offset;
      element.dispatchEvent(new Event("scroll"));
    },
    shorten: (end: number) => (element.scrollHeight = end + VIEW),
    place: () => place,
    heard,
    stop: () => stop?.(),
  };
}

it("keeps the wheel the page has not seen yet when the list writes its scroll", () => {
  const list = scrolledList(1_000, 980);
  list.write(1_000, 600);
  expect(list.place()).toBe(1_580);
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

it("takes the end of a list that became shorter than the write as told", () => {
  const list = scrolledList(0);
  list.write(166_000);
  list.shorten(82_262);
  list.tell(82_262);
  expect(list.heard).toEqual([82_262]);
  list.write(82_352);
  expect(list.place()).toBe(166_090);
  list.stop();
});

it("writes from the new end when the page still tells a place past it", () => {
  // The view grew at the end: the browser holds it at 43,473, and a wheel has taken it up 34.
  const list = scrolledList(43_600, 43_439);
  list.shorten(43_473);
  list.write(43_473);
  expect(list.place()).toBe(43_439);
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
