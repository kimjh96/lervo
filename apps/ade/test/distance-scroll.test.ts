import type { Virtualizer } from "@tanstack/react-virtual";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { distanceScroll } from "../src/features/conversation/view/distance-scroll";

type List = Virtualizer<HTMLDivElement, Element>;

const VIEW = 900;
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

it("takes the old place as told once the write has had its frames", () => {
  const list = scrolledList(119);
  list.write(6_691);
  nextFrame();
  nextFrame();
  list.tell(130);
  expect(list.heard).toEqual([130]);
  list.stop();
});

it("takes every place as told after a write no farther than the view", () => {
  const list = scrolledList(1_000);
  list.write(1_000 + VIEW);
  list.tell(1_010);
  expect(list.heard).toEqual([1_010]);
  list.stop();
});
