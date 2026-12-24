import type { Virtualizer } from "@tanstack/react-virtual";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { useEdges } from "../src/features/conversation/view/page-edges";
import { emptyPage } from "./empty-page";

afterEach(() => vi.unstubAllGlobals());

// A reader who wheels on at the top moves nothing, so no scroll event tells the list again. The
// place it read at the last one can lie out of reach of the edge, and is right only at rest.
it("asks for the earlier page as the scroll comes to rest, with no scroll event", async () => {
  const scroller = Object.assign(new EventTarget(), { clientHeight: 550 });
  const list = { scrollOffset: 2400, isScrolling: true, getDistanceFromEnd: () => 9000 };
  const loaders = { onLoadEarlier: vi.fn(), onLoadLater: vi.fn() };
  const pages = { items: [], hasEarlier: true, hasLater: true };
  const ref = { current: scroller as unknown as HTMLDivElement };
  const List = () => {
    useEdges(ref, list as unknown as Virtualizer<HTMLDivElement, Element>, loaders, pages, true);
    return null;
  };
  const root = createRoot(emptyPage());
  const draw = () => act(async () => root.render(createElement(List)));
  await draw();
  list.scrollOffset = 0;
  await draw();
  expect(loaders.onLoadEarlier).not.toHaveBeenCalled();
  list.isScrolling = false;
  await draw();
  expect(loaders.onLoadEarlier).toHaveBeenCalledTimes(1);
  expect(loaders.onLoadLater).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
