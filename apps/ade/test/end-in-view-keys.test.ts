import type { Virtualizer } from "@tanstack/react-virtual";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { useEndInView } from "../src/features/conversation/view/conversation-list/end-in-view";
import { keyScroll } from "../src/features/conversation/view/conversation-list/key-scroll";
import { readersScroll } from "../src/features/conversation/view/conversation-list/live-end";
import { emptyPage } from "./empty-page";

afterEach(() => vi.unstubAllGlobals());

const VIEW_PX = 600;
const LIST_PX = 2_000;
const ROW_PX = 40;

/** A list that stands at its end, as the page's only element. */
class List extends EventTarget {
  readonly clientHeight = VIEW_PX;
  readonly scrollHeight = LIST_PX;
  readonly scrollTop = LIST_PX - VIEW_PX;
  readonly parentElement = null;
  readonly contains = (other: unknown) => other === this;
  readonly matches = () => false;
}

/**
 * Presses `key` in a list at its live end, and tells whether it counted as the reader's scroll up.
 * The key goes the way of the page: past the list, then the handlers React runs at the root, which
 * may take it, then the window. A row then joins before any scroll shows, and `goesToEnd` tells
 * whether the list went to its end for it, and `runs` whether the key's scroll ran on before and
 * after a wheel then turned.
 */
async function press(key: string, taken = false) {
  const page = emptyPage();
  const view = Object.assign(new EventTarget(), window);
  vi.stubGlobal("window", view);
  vi.stubGlobal("Element", List);
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const list = new List();
  const element = list as unknown as HTMLDivElement;
  const reader = readersScroll();
  reader.standsAt(list.scrollTop);
  let length = LIST_PX;
  const cancelScroll = vi.fn();
  const scrollToEnd = vi.fn(({ onSettled }: { onSettled: () => void }) => onSettled());
  const virtualizer = {
    scrollElement: element,
    options: { count: 1, paddingStart: 0 },
    isScrolling: false,
    getTotalSize: () => length,
    getVirtualItems: () => [],
    scrollToEnd,
    cancelScroll,
  } as unknown as Virtualizer<HTMLDivElement, Element>;
  const keyed = keyScroll(() => undefined);
  const input = {
    scroller: { current: element },
    virtualizer,
    reader,
    keyed,
    reachesEnd: true,
    whole: true,
    endRoom: 0,
    rest: 0,
    onAtEnd: () => undefined,
  };
  const Log = ({ rows }: { rows: readonly string[] }) => {
    useEndInView({ ...input, rows });
    return null;
  };
  const root = createRoot(page);
  await act(async () => root.render(createElement(Log, { rows: [] })));
  const send = () => {
    const event = new Event("keydown", { cancelable: true });
    Object.assign(event, { key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false });
    Object.defineProperty(event, "target", { value: list });
    list.dispatchEvent(event);
    if (taken) event.preventDefault();
    view.dispatchEvent(event);
  };
  send();
  const told = { wentUp: reader.wentUp(element), cancels: cancelScroll.mock.calls.length };
  scrollToEnd.mockClear();
  length += ROW_PX;
  await act(async () => root.render(createElement(Log, { rows: ["joined"] })));
  const goesToEnd = scrollToEnd.mock.calls.length > 0;
  const runs = [keyed.runs()];
  list.dispatchEvent(Object.assign(new Event("wheel"), { deltaX: 0, deltaY: -1 }));
  runs.push(keyed.runs());
  await act(async () => root.unmount());
  const { length: cancels } = cancelScroll.mock.calls;
  send();
  expect(cancelScroll).toHaveBeenCalledTimes(cancels);
  return { ...told, goesToEnd, runs };
}

it("counts a key that scrolls the list up as the reader's scroll, and ends the list's own", async () => {
  expect(await press("PageUp")).toEqual({
    wentUp: true,
    cancels: 1,
    goesToEnd: false,
    runs: [true, false],
  });
  expect(await press("PageDown")).toEqual({
    wentUp: false,
    cancels: 0,
    goesToEnd: true,
    runs: [false, false],
  });
});

it("counts no key that something in the list took, though the list hears it first", async () => {
  expect(await press("PageUp", true)).toEqual({
    wentUp: false,
    cancels: 0,
    goesToEnd: true,
    runs: [false, false],
  });
});
