/**
 * Probe for pli_ba4e80e1, never merged. Installs `__probe(log)` in the page, which reads only when the
 * step's held row strayed, so no row judgment and no step that keeps its row does more
 * work. It reads the virtualizer the list exposes as `__list`: its scroll state, and for each
 * mounted row its index attribute, the key that index gives now, its laid-out height, the size
 * the virtualizer keeps for that key, its start, and whether the virtualizer watches this element
 * under that key.
 */
export const watchProbe = (page) =>
  page.evaluate(() => {
    if (globalThis.__probe !== undefined) return;
    globalThis.__probe = (log, stray) => {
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
