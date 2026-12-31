import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ConversationItem } from "@lervo/session-host-contract";
import { afterEach, expect, it, vi } from "vitest";

import {
  useDrawRecorded,
  useViewMoves,
} from "../src/features/conversation/view/conversation-list/view-moves";
import { type Adapters, AdaptersProvider, type JumpShown, type PageScroll } from "../src/ports";
import { emptyPage } from "./empty-page";

const VIEW_PX = 600;
const LIST_PX = 9_600;
const FRAME_MS = 16;
/** Frames enough for the button to be drawn, or gone, in one that was read. */
const FEW = 3;
/** What each draw of the conversation takes, and how long after its last wheel event a scroll is over. */
const DRAW_MS = 5;
const REST_MS = 3 * FRAME_MS;
const NO_ITEMS: readonly ConversationItem[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A list that stands at its end, with one row. */
class List extends EventTarget {
  readonly clientHeight = VIEW_PX;
  readonly scrollHeight = LIST_PX;
  readonly scrollTop = LIST_PX - VIEW_PX;
  readonly getBoundingClientRect = () => ({ top: 0 });
}

/** A watched list on a page whose frames run by hand, with the button's showings and the scrolls it records. */
async function watchedList() {
  const page = emptyPage();
  let now = 1_000;
  let asked: (() => void)[] = [];
  const ask = (run: () => void) => asked.push(run);
  const runAsked = () => {
    const due = asked;
    asked = [];
    for (const run of due) run();
  };
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", ask);
  vi.stubGlobal("addEventListener", () => undefined);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const list = new List();
  const row = { dataset: {}, offsetTop: list.scrollTop, nextElementSibling: null };
  const flow = {
    firstElementChild: row,
    getBoundingClientRect: () => ({ top: -list.scrollTop }),
  };
  const showings: JumpShown[] = [];
  const scrolls: PageScroll[] = [];
  const adapters = {
    viewMoves: {
      record: () => undefined,
      jumpShown: (shown: JumpShown) => showings.push(shown),
    },
    pageScrolls: {
      limits: () => Promise.resolve({ restMs: REST_MS, most: 100 }),
      record: (scroll: PageScroll) => scrolls.push(scroll),
    },
  } as unknown as Adapters;
  let watch: ReturnType<typeof useViewMoves> | undefined;
  const refs = {
    scroller: { current: list as unknown as HTMLElement },
    flow: { current: flow as unknown as HTMLElement },
  };
  const Watched = ({ draws }: { draws: number }) => {
    watch = useViewMoves(refs.scroller, refs.flow);
    now += DRAW_MS;
    // A render that waits for what it lacks: React drops it, and the drawn view stays.
    if (lacked !== null) throw lacked;
    // As the conversation does for rows it finds in its render, so React calls it again at once.
    const [found, setFound] = useState(draws);
    if (found !== draws) setFound(draws);
    useDrawRecorded(watch, NO_ITEMS);
    return null;
  };
  const root = createRoot(page);
  let lacked: Promise<void> | null = null;
  /** Draws the conversation, in two renders when its props are `new`. */
  let draws = 0;
  const redraw = (props: "same" | "new" = "same") => {
    if (props === "new") draws += 1;
    const watched = createElement(Watched, { draws });
    return act(async () =>
      root.render(createElement(AdaptersProvider, { value: adapters }, watched)),
    );
  };
  /** Begins a draw that React drops, and lets `passed` ms go by before what it waited for is there. */
  const dropDraw = async (passed: number) => {
    let arrive = () => {};
    const waited = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    lacked = waited;
    await redraw("new");
    now += passed;
    lacked = null;
    await act(async () => {
      arrive();
      await waited;
    });
  };
  await redraw();
  if (watch === undefined) throw new Error("The list was not drawn.");
  const { judged, jump } = watch;
  // Only now, so React keeps its own timers while it draws.
  vi.stubGlobal("setTimeout", ask);
  const frames = (count: number) => {
    for (let frame = 0; frame < count; frame += 1) {
      now += FRAME_MS;
      runAsked();
      // The frame's own timer, which reads what it painted.
      runAsked();
    }
  };
  frames(FEW);
  return {
    judged,
    showings,
    scrolls,
    redraw,
    dropDraw,
    frames,
    turnUp: () => list.dispatchEvent(Object.assign(new Event("wheel"), { deltaY: -40 })),
    turnDown: () => list.dispatchEvent(Object.assign(new Event("wheel"), { deltaY: 40 })),
    /** Draws "Jump to latest" for a few frames, or takes it away. */
    draw: (drawn: boolean) => {
      jump(drawn ? ({} as Element) : null);
      frames(FEW);
    },
  };
}

it("tells a showing by how the list let the view go for it", async () => {
  const { judged, showings, frames, turnUp, draw } = await watchedList();
  turnUp();
  judged(false, true);
  // A frame can be read between the judgment and the button it brings.
  frames(1);
  draw(true);
  judged(true, false);
  draw(false);
  expect(showings).toMatchObject([{ up: true, turnedUp: true, turnedDown: false }]);
});

it("tells a showing under a wheel that turned down from one a reader brought", async () => {
  const { judged, showings, turnDown, draw } = await watchedList();
  turnDown();
  judged(false, true);
  draw(true);
  judged(true, false);
  draw(false);
  expect(showings).toMatchObject([{ up: true, turnedUp: false, turnedDown: true }]);
});

it("tells a later showing nothing of a reader who was back before the button showed", async () => {
  const { judged, showings, frames, turnUp, draw } = await watchedList();
  turnUp();
  judged(false, true);
  judged(true, false);
  frames(FEW);
  // No judgment lets the view go for this one.
  draw(true);
  draw(false);
  expect(showings).toMatchObject([{ up: false, turnedUp: false }]);
});

it("tells what drawing the conversation took in each frame of a scroll, and nothing from before it", async () => {
  const { scrolls, redraw, frames, turnDown } = await watchedList();
  // The frames of the opening are read until the view has stood still for a while.
  frames(20);
  await redraw();
  turnDown();
  frames(1);
  await redraw();
  await redraw();
  frames(1);
  frames(FEW);
  const drawn = scrolls.map(({ frames }) => frames.map(({ drawMs }) => drawMs));
  expect(drawn).toEqual([[0, 2 * DRAW_MS, 0]]);
});

it("counts each render of a draw that React calls again for a state set in it", async () => {
  const { scrolls, redraw, frames, turnDown } = await watchedList();
  turnDown();
  frames(1);
  await redraw("new");
  frames(FEW);
  expect(scrolls.flatMap(({ frames }) => frames.map(({ drawMs }) => drawMs))).toContain(
    2 * DRAW_MS,
  );
});

it("counts nothing from a draw that React dropped", async () => {
  const { scrolls, dropDraw, frames, turnDown } = await watchedList();
  turnDown();
  frames(1);
  await dropDraw(1_000);
  frames(FEW);
  const drawn = scrolls.flatMap(({ frames }) => frames.map(({ drawMs }) => drawMs));
  expect(drawn).toContain(2 * DRAW_MS);
  expect(Math.max(...drawn)).toBe(2 * DRAW_MS);
});
