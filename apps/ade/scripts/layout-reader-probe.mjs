/**
 * Probe for pli_ba4e80e1, never merged. Installs `__probe(log)` in the page, which reads only when the
 * step's held row strayed, so no row judgment and no step that keeps its row does more
 * work. It reads the virtualizer the list exposes as `__list`: its scroll state, and for each
 * mounted row its index attribute, the key that index gives now, its laid-out height, the size
 * the virtualizer keeps for that key, its start, and whether the virtualizer watches this element
 * under that key.
 */
/* global document, getComputedStyle, ResizeObserver -- handed to the page */
export const watchProbe = (page) =>
  page.evaluate(() => {
    if (globalThis.__probe !== undefined) return;
    // Each frame's end, on the scene's own frame tick (`watchFrameEnds`), after its reader: when,
    // the held row's top, the scroll, the layout's height, the virtualizer's offset, the end of
    // its last measurement, how many sizes it keeps, and how many rows it watches. The last 16.
    const log = document.querySelector('[role="log"]');
    let scroller = log;
    while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
      scroller = scroller.parentElement;
    const tick = [...document.body.children].find(
      (element) => element.style.position === "fixed" && element.style.height === "1px",
    );
    const frames = [];
    new ResizeObserver(() => {
      const list = globalThis.__list;
      const row = globalThis.__held;
      frames.push([
        performance.now(),
        row?.isConnected === true ? row.getBoundingClientRect().top : null,
        scroller.scrollTop,
        scroller.scrollHeight,
        list?.scrollOffset ?? null,
        list?.measurementsCache.at(-1)?.end ?? null,
        list?.itemSizeCache.size ?? null,
        list?.elementsCache.size ?? null,
      ]);
      if (frames.length > 16) frames.shift();
    }).observe(tick);
    globalThis.__probe = (log, stray, began) => {
      const list = globalThis.__list;
      if (list === undefined || Math.abs(stray) < 2) return null;
      return {
        holdOffset: list._holdOffset,
        reportedOverscroll: list._reportedOverscroll,
        pendingScrollAnchor: list.pendingScrollAnchor ?? null,
        scrollState:
          list.scrollState === null
            ? null
            : { phase: list.scrollState.phase, index: list.scrollState.index ?? null },
        pendingWrite: list.pendingWrite,
        clamped: list._clampedAdjustment,
        isScrolling: list.isScrolling,
        scrollOffset: list.scrollOffset,
        count: list.options.count,
        frames: frames
          .filter((frame) => frame[0] >= began)
          .map(([at, ...rest]) => [Math.round(at - began), ...rest]),
        rows: [...log.querySelectorAll("[data-index]")].map((element) => {
          const index = Number(element.getAttribute("data-index"));
          const key = list.options.getItemKey(index);
          return [
            index,
            String(key),
            element.getBoundingClientRect().height,
            list.itemSizeCache.get(key) ?? null,
            list.measurementsCache[index]?.start ?? null,
            list.elementsCache.get(key) === element ? 1 : 0,
          ];
        }),
      };
    };
  });
