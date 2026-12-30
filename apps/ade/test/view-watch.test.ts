import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { useViewMoves } from "../src/features/conversation/view/conversation-list/view-moves";
import { type Adapters, AdaptersProvider, type JumpShown } from "../src/ports";
import { emptyPage } from "./empty-page";

const VIEW_PX = 600;
const LIST_PX = 9_600;
const FRAME_MS = 16;
/** Frames enough for the button to be drawn, or gone, in one that was read. */
const FEW = 3;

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

/** A watched list on a page whose frames run by hand, and each showing of the button it records. */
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
  const adapters = {
    viewMoves: {
      record: () => undefined,
      jumpShown: (shown: JumpShown) => showings.push(shown),
    },
    pageScrolls: { limits: () => Promise.resolve(null), record: () => undefined },
  } as unknown as Adapters;
  let watch: ReturnType<typeof useViewMoves> | undefined;
  const Watched = () => {
    watch = useViewMoves(
      { current: list as unknown as HTMLElement },
      { current: flow as unknown as HTMLElement },
    );
    return null;
  };
  const root = createRoot(page);
  await act(async () =>
    root.render(createElement(AdaptersProvider, { value: adapters }, createElement(Watched))),
  );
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
