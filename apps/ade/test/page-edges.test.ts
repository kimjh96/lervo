import type { Virtualizer } from "@tanstack/react-virtual";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { useEdges } from "../src/features/conversation/view/conversation-list/page-edges";
import { emptyPage } from "./empty-page";

afterEach(() => vi.unstubAllGlobals());

const VIEW_PX = 550;

/** A list whose window has a page past each edge, with the reader `views` from the first row. */
function edgesAt(views: number) {
  const scroller = Object.assign(new EventTarget(), { clientHeight: VIEW_PX });
  const list = {
    scrollOffset: views * VIEW_PX,
    isScrolling: true,
    getDistanceFromEnd: () => 20 * VIEW_PX,
  };
  const loaders = { onLoadEarlier: vi.fn(), onLoadLater: vi.fn() };
  const pages = { items: [], hasEarlier: true, hasLater: true };
  const ref = { current: scroller as unknown as HTMLDivElement };
  const virtualizer = list as unknown as Virtualizer<HTMLDivElement, Element>;
  const List = ({ live }: { live: boolean }) => {
    useEdges(ref, virtualizer, loaders, pages, true, live);
    return null;
  };
  const root = createRoot(emptyPage());
  const draw = (live = false) => act(async () => root.render(createElement(List, { live })));
  const scroll = () => scroller.dispatchEvent(new Event("scroll"));
  return { list, loaders, draw, scroll, close: () => act(async () => root.unmount()) };
}

// A reader who wheels on at the top moves nothing, so no scroll event tells the list again. The
// place it read at the last one can lie out of reach of the edge, and is right only at rest.
it("asks for the earlier page as the scroll comes to rest, with no scroll event", async () => {
  const { list, loaders, draw, close } = edgesAt(9);
  await draw();
  list.scrollOffset = 0;
  await draw();
  expect(loaders.onLoadEarlier).not.toHaveBeenCalled();
  list.isScrolling = false;
  await draw();
  expect(loaders.onLoadEarlier).toHaveBeenCalledTimes(1);
  expect(loaders.onLoadLater).not.toHaveBeenCalled();
  await close();
});

// Rows shorter than the far reach open a conversation, and nobody has scrolled yet.
it("asks from afar only once the reader has left the live end", async () => {
  const { list, loaders, draw, scroll, close } = edgesAt(5);
  list.isScrolling = false;
  await draw(true);
  scroll();
  expect(loaders.onLoadEarlier).not.toHaveBeenCalled();
  await draw(false);
  scroll();
  expect(loaders.onLoadEarlier).toHaveBeenCalledTimes(1);
  await close();
});
