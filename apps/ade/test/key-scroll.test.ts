import type { Virtualizer } from "@tanstack/react-virtual";
import { act, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  keyScroll,
  type KeyScroll,
  useKeyScroll,
} from "../src/features/conversation/view/conversation-list/key-scroll";
import { FRAMES_TOLD } from "../src/features/conversation/view/conversation-list/scroll-thread";
import { emptyPage } from "./empty-page";

const VIEW_PX = 600;
const LIST_PX = 2_000;
const END_PX = LIST_PX - VIEW_PX;
const UP = -1;
const DOWN = 1;

let frames: FrameRequestCallback[] = [];
const passFrames = (count: number) => {
  for (let passed = 0; passed < count; passed += 1) {
    const due = frames;
    frames = [];
    for (const run of due) run(0);
  }
};

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
});
afterEach(() => vi.unstubAllGlobals());

const listAt = (scrollTop: number) =>
  ({ scrollTop, clientHeight: VIEW_PX, scrollHeight: LIST_PX }) as Element;

it("awaits a key's scroll for as long as it can still be told, and says once that it is over", () => {
  const onOver = vi.fn();
  const keyed = keyScroll(onOver, () => false);
  expect(keyed.awaited()).toBe(false);
  keyed.asks(listAt(END_PX), UP);
  passFrames(FRAMES_TOLD - 1);
  expect(keyed.awaited()).toBe(true);
  expect(onOver).not.toHaveBeenCalled();
  passFrames(1);
  expect(keyed.awaited()).toBe(false);
  expect(onOver).toHaveBeenCalledTimes(1);
});

it("counts the time anew from a key pressed meanwhile", () => {
  const onOver = vi.fn();
  const keyed = keyScroll(onOver, () => false);
  keyed.asks(listAt(END_PX), UP);
  passFrames(FRAMES_TOLD - 1);
  keyed.asks(listAt(END_PX), UP);
  passFrames(FRAMES_TOLD - 1);
  expect(keyed.awaited()).toBe(true);
  expect(onOver).not.toHaveBeenCalled();
  passFrames(1);
  expect(keyed.awaited()).toBe(false);
  expect(onOver).toHaveBeenCalledTimes(1);
});

it("awaits nothing of a key that finds no room its way", () => {
  const keyed = keyScroll(
    () => undefined,
    () => false,
  );
  keyed.asks(listAt(0), UP);
  expect(keyed.awaited()).toBe(false);
  keyed.asks(listAt(END_PX), DOWN);
  expect(keyed.awaited()).toBe(false);
  keyed.asks(listAt(0), DOWN);
  expect(keyed.awaited()).toBe(true);
});

it("runs from the key until its scroll is over, and not for a scroll no key asked for", () => {
  let scrolling = true;
  const keyed = keyScroll(
    () => undefined,
    () => scrolling,
  );
  expect(keyed.runs()).toBe(false);
  scrolling = false;
  keyed.asks(listAt(END_PX), UP);
  expect(keyed.runs()).toBe(true);
  scrolling = true;
  passFrames(FRAMES_TOLD);
  expect(keyed.runs()).toBe(true);
  scrolling = false;
  expect(keyed.runs()).toBe(false);
  scrolling = true;
  expect(keyed.runs()).toBe(false);
});

/**
 * Presses a key in a drawn list and lets its time pass, with the list told of its scroll or not.
 * Returns what each commit from the key on found: whether the key's scroll was still awaited.
 */
async function commitsAfterKey(told: boolean) {
  const page = emptyPage();
  const virtualizer = { isScrolling: false };
  const commits: boolean[] = [];
  let keyed: KeyScroll | undefined;
  const Log = () => {
    const mine = useKeyScroll(virtualizer as Virtualizer<HTMLDivElement, Element>);
    useLayoutEffect(() => {
      keyed = mine;
      commits.push(mine.awaited());
    });
    return null;
  };
  const root = createRoot(page);
  await act(async () => root.render(createElement(Log)));
  commits.length = 0;
  keyed?.asks(listAt(END_PX), UP);
  virtualizer.isScrolling = told;
  await act(async () => passFrames(FRAMES_TOLD));
  await act(async () => root.unmount());
  return commits;
}

it("commits the list once a key that scrolled nothing is over, so what waited for it goes on", async () => {
  expect(await commitsAfterKey(false)).toEqual([false]);
});

it("leaves the commit to the end of the scroll where the key's scroll was told", async () => {
  expect(await commitsAfterKey(true)).toEqual([]);
});
