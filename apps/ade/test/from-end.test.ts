import type { Virtualizer } from "@tanstack/react-virtual";
import { describe, expect, it } from "vitest";

import { fromEndScroll } from "../src/features/conversation/view/from-end";

type List = Virtualizer<HTMLDivElement, Element>;

/** A scroller above its end and a virtualizer that reads it, with only what the port touches. */
function listAt(scrollTop: number, isScrolling = false) {
  const element = Object.assign(new EventTarget(), { scrollTop });
  const list = {
    scrollElement: element,
    targetWindow: { setTimeout, clearTimeout },
    options: { useScrollendEvent: false, isScrollingResetDelay: 150 },
    isScrolling,
  } as unknown as List;
  return { element, list };
}

describe("fromEndScroll", () => {
  it("brings the virtualizer the distance from the end the view wrote, before its scroll event", () => {
    const scroll = fromEndScroll();
    const { element, list } = listAt(-120);
    const heard: [number, boolean][] = [];
    const stop = scroll.observeElementOffset(list, (offset, scrolling) => {
      heard.push([offset, scrolling]);
    });
    element.scrollTop = -156.5;
    scroll.hear(list);
    expect(heard).toEqual([[156.5, false]]);
    stop();
  });

  it("keeps the virtualizer's own word on whether the reader scrolls", () => {
    const scroll = fromEndScroll();
    const { list } = listAt(-40, true);
    const heard: boolean[] = [];
    const stop = scroll.observeElementOffset(list, (_offset, scrolling) => heard.push(scrolling));
    scroll.hear(list);
    expect(heard).toEqual([true]);
    stop();
  });

  it("brings nothing once the virtualizer stops listening", () => {
    const scroll = fromEndScroll();
    const { list } = listAt(-40);
    const heard: number[] = [];
    scroll.observeElementOffset(list, (offset) => heard.push(offset))();
    scroll.hear(list);
    expect(heard).toEqual([]);
  });
});
