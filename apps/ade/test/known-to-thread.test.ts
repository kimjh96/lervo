import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useKnownToThread } from "../src/features/conversation/view/conversation-list/known-to-thread";
import { FRAMES_TO_ARRIVE } from "../src/features/conversation/view/conversation-list/scroll-thread";
import { emptyPage } from "./empty-page";

let seen = false;
vi.mock("@lervo/ui", () => ({ useViewSeen: () => seen }));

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

/** A list in a view that is `seen` or waits unseen, and whether the thread that scrolls has it. */
function listIn() {
  const root = createRoot(emptyPage());
  let known = () => false;
  const List = () => {
    known = useKnownToThread();
    return null;
  };
  return {
    show: (next: boolean) => {
      seen = next;
      act(() => root.render(createElement(List)));
    },
    known: () => known(),
    leave: () => act(() => root.unmount()),
  };
}

it("knows the list only once the first frame that draws its view is over", () => {
  const list = listIn();
  list.show(false);
  passFrames(FRAMES_TO_ARRIVE * 2);
  expect(list.known()).toBe(false);
  list.show(true);
  expect(list.known()).toBe(false);
  passFrames(FRAMES_TO_ARRIVE - 1);
  expect(list.known()).toBe(false);
  passFrames(1);
  expect(list.known()).toBe(true);
  list.leave();
});

it("does not know a list whose view was taken back before a frame drew it", () => {
  const list = listIn();
  list.show(true);
  list.show(false);
  passFrames(FRAMES_TO_ARRIVE);
  expect(list.known()).toBe(false);
  list.leave();
});
