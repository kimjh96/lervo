import type { ConversationItem } from "@lervo/session-host-contract";
import type { Virtualizer } from "@tanstack/react-virtual";
import { type RefObject, useEffect, useEffectEvent, useState } from "react";

import { grownEdges } from "../../model/grown-edges";

/** A window of the conversation's items, and whether pages lie before or after it. */
interface PagedWindow {
  readonly items: readonly ConversationItem[];
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
}

/**
 * How many viewports from the first row an earlier page loads. Away from the live end, far enough
 * that the page is read and all its rows are measured, four a frame, before a reader who wheels on
 * is near the top: asked for at 3 viewports it was half measured there, and landed in two parts,
 * each with a stop of the scroll (pli_00f45035). At the live end nobody reads toward it yet, and the
 * rows a conversation opens with can be shorter than that reach, so each opening loaded pages.
 */
const EARLIER_VIEWPORTS = { live: 1.5, away: 8 };
/** How many viewports from the last row a later page loads; it lands below the reader. */
const LATER_VIEWPORTS = 3;
/** Both edges of the window. */
const BOTH_EDGES: { readonly earlier: boolean; readonly later: boolean } = {
  earlier: true,
  later: true,
};
/** No items, as before the first window. */
const NO_ITEMS: readonly ConversationItem[] = [];

/**
 * Asks at each scroll, and as the scroll comes to rest, for the page at either edge the view is
 * within reach of. At a scroll's own event the list can still take the reader for further down
 * (`distanceScroll`), and one who wheels on at the top moves nothing, so no event follows; at rest
 * the list knows where the view stands (pli_e6211574).
 *
 * A page that lands can show no row, as one inside a turn longer than a page, so the list asks
 * again at each edge the window grows at; an edge the window only dropped items from asks for
 * nothing, so a window within reach of both edges does not trade one edge's page for the other's
 * without end (`grownEdges`).
 *
 * It asks only while `ready`: once a page that waits to land has landed (`usePageLanding`), and once
 * the list has settled at its end. Until then its offset is the top it starts at,
 * and each opening loaded an earlier page that nobody had scrolled to. How far it reaches for an
 * earlier page depends on whether the view stands at the `live` end.
 */
export function useEdges(
  scroller: RefObject<HTMLDivElement | null>,
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  loaders: { onLoadEarlier: () => void; onLoadLater: () => void },
  window: PagedWindow,
  ready: boolean,
  live: boolean,
): void {
  const load = useEffectEvent((element: HTMLElement, edges = BOTH_EDGES) => {
    if (!ready) return;
    const reaches = (distance: number, viewports: number) =>
      distance < element.clientHeight * viewports;
    // The place in the list's layout: the element itself lags it while the virtualizer holds a
    // landed page's correction, so read from the element one page would ask for the next.
    const toStart = virtualizer.scrollOffset ?? 0;
    const toEnd = virtualizer.getDistanceFromEnd();
    const earlier = live ? EARLIER_VIEWPORTS.live : EARLIER_VIEWPORTS.away;
    if (edges.earlier && window.hasEarlier && reaches(toStart, earlier)) loaders.onLoadEarlier();
    if (edges.later && window.hasLater && reaches(toEnd, LATER_VIEWPORTS)) loaders.onLoadLater();
  });
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const scrolled = () => load(element);
    element.addEventListener("scroll", scrolled, { passive: true });
    return () => element.removeEventListener("scroll", scrolled);
  }, [scroller]);
  const rests = !virtualizer.isScrolling;
  useEffect(() => {
    const element = scroller.current;
    if (element !== null && rests) load(element);
  }, [scroller, rests]);
  const [grown, setGrown] = useState({ items: NO_ITEMS, edges: BOTH_EDGES });
  if (grown.items !== window.items)
    setGrown({ items: window.items, edges: grownEdges(grown.items, window.items) });
  useEffect(() => {
    const element = scroller.current;
    if (element !== null) load(element, grown.edges);
  }, [scroller, grown.edges, ready]);
}
