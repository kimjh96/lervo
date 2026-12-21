/**
 * Probe for pli_ba4e80e1, never merged. Installs `__probe(log)` in the page, which reads only when the
 * step's held row strayed, so no row judgment and no step that keeps its row does more
 * work. It reads the virtualizer the list exposes as `__list`: its scroll state, and for each
 * mounted row its index attribute, the key that index gives now, its laid-out height, the size
 * the virtualizer keeps for that key, its start, and whether the virtualizer watches this element
 * under that key.
 */
/* global document, getComputedStyle, HTMLElement, ResizeObserver -- handed to the page */
export const watchProbe = (page) =>
  page.evaluate(() => {
    if (globalThis.__probe !== undefined) return;
    // Each frame's end, on the scene's own frame tick (`watchFrameEnds`), after its reader: when,
    // the frame count, the held row's top, the scroll, the layout's height, the virtualizer's offset, the end of
    // its last measurement, how many sizes it keeps, and how many rows it watches. The last 16.
    const log = document.querySelector('[role="log"]');
    let scroller = log;
    while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
      scroller = scroller.parentElement;
    const tick = [...document.body.children].find(
      (element) => element.style.position === "fixed" && element.style.height === "1px",
    );
    const frames = [];
    // The order of one step's effects: a frame count each animation frame raises, and, in the
    // order they ran, the scene's reads, each element the virtualizer starts watching (with its
    // callers), and each size it takes (from which observer delivery, with the scroll around it).
    // The last 400.
    let frame = 0;
    const beat = () => {
      frame += 1;
      globalThis.requestAnimationFrame(beat);
    };
    globalThis.requestAnimationFrame(beat);
    const events = [];
    const note = (event) => {
      events.push([performance.now(), frame, ...event]);
      if (events.length > 400) events.shift();
    };
    const callers = () =>
      new Error().stack
        .split("\n")
        .slice(3, 40)
        .map((line) => line.trim().replace(/https?:\/\/[^/]+\/assets\//, ""))
        .join(" < ");
    // Each height the list's measured boxes give (`useBoxHeight` reads `offsetHeight`): the
    // earlier line above the rows, the room under them, and the dock beside the log.
    const list = log.firstElementChild;
    const boxes = [
      ["earlier", list?.firstElementChild],
      ["endRoom", list?.lastElementChild],
      ["dock", log.nextElementSibling],
    ];
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight").get;
    for (const [name, box] of boxes) {
      if (box === null || box === undefined) continue;
      Object.defineProperty(box, "offsetHeight", {
        configurable: true,
        get() {
          const value = height.call(this);
          note(["box", name, value]);
          return value;
        },
      });
    }
    // Each relative scroll the list writes (`writesTheChange`), with the scroll before it and its callers.
    const scrollBy = scroller.scrollBy.bind(scroller);
    scroller.scrollBy = (options, before = scroller.scrollTop) =>
      note(["write", options?.top, before, (scrollBy(options), scroller.scrollTop), callers()]);
    const wrapped = new WeakSet();
    const batches = new WeakMap();
    let deliveries = 0;
    const wrap = (list) => {
      if (list === undefined || wrapped.has(list)) return;
      wrapped.add(list);
      const observe = list.observer.observe;
      list.observer.observe = (target) => {
        note(["observe", target.getAttribute?.("data-index") ?? null, callers()]);
        return observe(target);
      };
      const resizeItem = list.resizeItem;
      list.resizeItem = (index, size) => {
        const batch = list._resizeBatch;
        if (batch !== null && !batches.has(batch)) {
          deliveries += 1;
          batches.set(batch, deliveries);
        }
        const scrolled = scroller.scrollTop;
        const result = resizeItem(index, size);
        note([
          "size",
          index,
          size,
          batch === null ? "attach" : batches.get(batch),
          scrolled,
          scroller.scrollTop,
        ]);
        return result;
      };
    };
    new ResizeObserver(() => {
      const list = globalThis.__list;
      wrap(list);
      const row = globalThis.__held;
      const top = row?.isConnected === true ? row.getBoundingClientRect().top : null;
      note(["read", top, scroller.scrollTop]);
      frames.push([
        performance.now(),
        frame,
        top,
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
        at: Math.round((performance.now() - began) * 10) / 10,
        frame,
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
        events: events
          .filter((event) => event[0] >= began)
          .map(([at, ...rest]) => [Math.round((at - began) * 10) / 10, ...rest]),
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
