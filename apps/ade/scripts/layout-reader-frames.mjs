// The reader's frames in the layout check's long conversation (ADE motion, "Following the
// stream"; pli_8ba71878, pli_293eb314): what one wheel step, a rest, or a line opened in view does
// to the row the reader holds, each read at the end of the frames it paints, and what wrote the
// scroll.
// `layout-reader-steps.mjs` sends them through a pass and judges what they read.
//
// The step moves the list itself rather than through the browser's wheel: how far one wheel turn
// scrolls, and in which frame, is the platform's (Linux WebKit scrolls it smoothly over several
// frames, macOS WebKit can apply it a frame late), so a step through `page.mouse.wheel` reads the
// platform, not the view. The wheel event still goes first, as a real wheel's does, so the view
// reads the reader's own scroll.
/* global document, Element, getComputedStyle, requestAnimationFrame, ResizeObserver, WheelEvent -- handed to the page */

import { REPOSITORY_ROOT } from "./interface-sources.mjs";
import { changedParts, watchShapes } from "./layout-row-shape.mjs";
import { readTokensSync } from "./token-file.mjs";

/** How long after the reader's last input their scroll rests, the app's token. */
export const REST_MS = Number.parseFloat(
  readTokensSync(REPOSITORY_ROOT, "layout").motion.duration.scrollRest.$value,
);
/** How long the reader rests before the row they hold is read again: past the scroll's rest. */
export const REST_READ_MS = 600;

/**
 * Reads the row the reader holds (`globalThis.__held`) at the end of every frame, once per page,
 * where the browser paints it: in a ResizeObserver made after the list's, on an element whose width
 * changes every frame, so its callback runs after the list's measures and the scroll they adjusted,
 * just before the paint. A read in a task between frames could see the rows a render committed
 * before the frame that measures them: rows that mounted at their estimate and showed nothing read
 * 636 px off in a step whose painted frames kept the row (pli_750bd8c7). The callback order holds
 * while the list keeps one virtualizer, as each scene's page does.
 *
 * `globalThis.__frameEnd()` resolves with the held row's top at the next frame's end, or null when
 * the row is gone; while `globalThis.__ends` is an array, each frame's top is added to it.
 */
const watchFrameEnds = (page) =>
  page.evaluate(() => {
    if (globalThis.__frameEnd !== undefined) return;
    const tick = document.createElement("div");
    tick.style.cssText = "position:fixed;top:0;left:0;height:1px;width:1px;pointer-events:none";
    document.body.append(tick);
    let width = 1;
    const flip = () => {
      width = 3 - width;
      tick.style.width = `${String(width)}px`;
      requestAnimationFrame(flip);
    };
    requestAnimationFrame(flip);
    let waiting = [];
    globalThis.__ends = null;
    new ResizeObserver(() => {
      const row = globalThis.__held;
      const top = row?.isConnected === true ? row.getBoundingClientRect().top : null;
      globalThis.__heldEnd = { row, top };
      if (Array.isArray(globalThis.__ends) && top !== null) globalThis.__ends.push(top);
      const done = waiting;
      waiting = [];
      for (const resolve of done) resolve(top);
    }).observe(tick);
    globalThis.__frameEnd = () => new Promise((resolve) => waiting.push(resolve));
  });

/**
 * How far the row the reader holds moves while they rest, as what waited lands, with the row's
 * index and the view's distance from the start on both sides of the rest, and the writes the list
 * made in it with the scroll each found, so a failure names where the row went and who moved it.
 * The row's move is counted from where the last step or opened line left it
 * (`globalThis.__heldAt`), so what lands between that read and the rest counts too: 76 replies
 * that landed there moved the row by about 23,000 px, and a rest that read the row only after they
 * landed saw it still (pli_39f42f88).
 */
export const rested = async (page, wait) => {
  await watchFrameEnds(page);
  return page.evaluate(async (ms) => {
    const log = document.querySelector('[role="log"]');
    let scroller = log;
    while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
      scroller = scroller.parentElement;
    // The row the last step held, or, when the list let it go in that step, the row in view
    // nearest the middle: the reader rests on what they see.
    let row = globalThis.__held;
    const held = row?.isConnected === true;
    if (!held) {
      const view = scroller.getBoundingClientRect();
      const middle = (view.top + view.bottom) / 2;
      row = null;
      for (const candidate of log.querySelectorAll("[data-index]")) {
        const box = candidate.getBoundingClientRect();
        if (box.bottom < view.top || box.top > view.bottom) continue;
        if (
          row === null ||
          Math.abs(box.top - middle) < Math.abs(row.getBoundingClientRect().top - middle)
        )
          row = candidate;
      }
      globalThis.__held = row;
    }
    const read = () => ({
      connected: row?.isConnected === true,
      index: row?.dataset.index ?? null,
      top: row?.isConnected === true ? row.getBoundingClientRect().top : null,
      rows: log.querySelectorAll("[data-index]").length,
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      // Whether the room under the newest row still shows, as a step reads it (`turn`).
      endRoomInView:
        (log.querySelector('[data-index="0"]')?.getBoundingClientRect().bottom ?? Infinity) <
        scroller.getBoundingClientRect().bottom,
    });
    globalThis.__wrote = [];
    // A row the rest picks anew is read where the next frame paints it.
    if (!held) await globalThis.__frameEnd();
    const before = read();
    if (held && before.top !== null && typeof globalThis.__heldAt === "number")
      before.top = globalThis.__heldAt;
    await new Promise((done) => setTimeout(done, ms));
    // The read is the painted frame's, as a step's is. Read in the animation frame, it saw a reply
    // below that grew in that frame before the view kept the reader's row: the row read 36.64 px off
    // and painted where it was, in 4 of 4 such rests under a runner's load (2026-12-15;
    // pli_39f42f88).
    await globalThis.__frameEnd();
    const after = read();
    const moved = before.top !== null && after.top !== null ? after.top - before.top : null;
    return {
      moved,
      held,
      // A rest that began where the room under the newest row showed, where the view moves with
      // the agent's reply as at the live end.
      endRoomInView: before.endRoomInView,
      before,
      after,
      wrote: globalThis.__wrote,
    };
  }, wait);
};

/**
 * Counts each write to the list's scroll that is not the reader's, once per page. Each keeps how it
 * was made, what it asked, who made it, and how long after the reader's last input it came, so a
 * failure names the code that wrote, not only that something did.
 */
const watchWrites = (page) =>
  page.evaluate(() => {
    if (globalThis.__writes !== undefined) return;
    const log = document.querySelector('[role="log"]');
    let scroller = log;
    while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
      scroller = scroller.parentElement;
    globalThis.__writes = 0;
    globalThis.__wrote = [];
    const count = (how, value) => {
      if (globalThis.__reader === true) return;
      globalThis.__writes += 1;
      const at = performance.now();
      globalThis.__wrote.push({
        how,
        value: JSON.stringify(value),
        found: scroller.scrollTop,
        at,
        since: Math.round(at - globalThis.__moved),
        by: (new Error().stack ?? "").split("\n").slice(2, 7).join(" < "),
      });
    };
    // The browser reports the reader's scroll a frame later, which the list reads as their
    // scroll still moving; after the list's own write, the next report is that write's.
    scroller.addEventListener(
      "scroll",
      () => {
        if (globalThis.__wrote.length === 0) globalThis.__moved = performance.now();
      },
      { passive: true },
    );
    const top = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get() {
        return top.get.call(this);
      },
      set(value) {
        count("scrollTop", value);
        top.set.call(this, value);
      },
    });
    for (const name of ["scroll", "scrollBy", "scrollTo"]) {
      const write = scroller[name];
      scroller[name] = function (...args) {
        count(name, args[0]);
        return write.apply(this, args);
      };
    }
  });

/**
 * One step: holds the row given by `globalThis.__held`, or the row nearest the view's middle when
 * that one left the view, turns the wheel by `step` (up when positive), and reads how far the held
 * row moved in the painted frame where it stood farthest from where the reader's scroll put it, how
 * far the reader scrolled, whether the list follows the live end, and whether it shows the
 * conversation's end. The list may write the scroll to keep the reader's rows; what the reader
 * sees is the painted row, so the step judges that and keeps each write as evidence (pli_750bd8c7).
 */
export const turn = async (page, step) => {
  await watchWrites(page);
  await watchShapes(page);
  await watchFrameEnds(page);
  const { shapes, ...read } = await page.evaluate(
    async ({ by, rest }) => {
      const log = document.querySelector('[role="log"]');
      let scroller = log;
      while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
        scroller = scroller.parentElement;
      // A list that lays out from its end scrolls to positions below zero, its end's position.
      const fromStart = () =>
        scroller.scrollTop +
        (getComputedStyle(scroller).flexDirection === "column-reverse"
          ? scroller.scrollHeight - scroller.clientHeight
          : 0);
      const fromEnd = () => scroller.scrollHeight - scroller.clientHeight - fromStart();
      const began = performance.now();
      globalThis.__wrote = [];
      const view = scroller.getBoundingClientRect();
      const inView = (row) => {
        if (row?.isConnected !== true) return false;
        const top = row.getBoundingClientRect().top;
        return top >= view.top && top <= view.bottom - 40;
      };
      let row = globalThis.__held;
      if (!inView(row)) {
        const middle = (view.top + view.bottom) / 2;
        row = null;
        for (const candidate of log.querySelectorAll("[data-index]")) {
          const box = candidate.getBoundingClientRect();
          if (box.bottom < view.top || box.top > view.bottom) continue;
          if (
            row === null ||
            Math.abs(box.top - middle) < Math.abs(row.getBoundingClientRect().top - middle)
          )
            row = candidate;
        }
        globalThis.__held = row;
      }
      const shaped = globalThis.__shape(row);
      // Where the browser last painted the held row: a row picked anew waits for a frame's end.
      if (row !== null && globalThis.__heldEnd?.row !== row) await globalThis.__frameEnd();
      const before = row === null ? null : globalThis.__heldEnd.top;
      const from = scroller.scrollTop;
      globalThis.__moved = performance.now();
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -by, bubbles: true }));
      globalThis.__reader = true;
      scroller.scrollTop = from - by;
      globalThis.__reader = false;
      // What the reader scrolled: one step, or as far as the browser let them. Where the list ends is
      // the browser's rounding of its height, not zero: Linux WebKit ended this list at 1, and a step
      // that reached it scrolled 8 px from -7 (pli_c053a5bb).
      const scrolled = from - scroller.scrollTop;
      // The agent's reply grows in the same moment, before the browser sends the scroll's event: a
      // view that learns of the reader's scroll only from that event follows the reply and pulls the
      // reader back to the live end (pli_293eb314).
      globalThis.__layout.earlierDelta();
      // Each frame's end from here adds where the held row was painted (`watchFrameEnds`). A frame's
      // animations advance before its frame callbacks, and a row measured anew is kept in place only
      // after layout, before the paint: a read in the frame's callbacks saw a space that grew in that
      // frame before the view kept the reader's row.
      globalThis.__ends = [];
      await new Promise((done) => requestAnimationFrame(done));
      await new Promise((done) => setTimeout(done));
      const shapes =
        before !== null && row.isConnected ? { from: shaped, to: globalThis.__shape(row) } : null;
      const wrote = globalThis.__wrote.map((write) => ({
        ...write,
        at: Math.round(write.at - began),
      }));
      const settled = {
        fromEnd: fromEnd(),
        windowEnd: globalThis.__layout.earlierEnd() ?? null,
        laterLanded: globalThis.__layout.earlierLaterLanded(),
        holdsLiveEnd: globalThis.__layout.earlierHoldsLiveEnd(),
        took: Math.round(performance.now() - began),
        rested: performance.now() - globalThis.__moved >= rest,
        // Whether the room under the newest row still shows: the newest row's end stands in the
        // view, under the dock, and the view moves with that row as it does at the live end, so the
        // agent's reply moves the rows in view by its growth (conversation-scroll.md, "Rows below
        // the reader"; pli_750bd8c7).
        endRoomInView:
          (log.querySelector('[data-index="0"]')?.getBoundingClientRect().bottom ?? Infinity) <
          view.bottom,
      };
      // Whether the list follows the live end is what the view rendered once it heard the step's
      // scroll. The browser sends the scroll's event before the painted frame, and the view renders
      // what it heard in a task after that event, so a read in the painted frame can still see the
      // window before the step: the step that reached the live end read as away from it, and the
      // agent's reply then moved the rows of a rest the check held there (pli_39f42f88).
      await new Promise((done) => requestAnimationFrame(done));
      await new Promise((done) => setTimeout(done));
      const ends = globalThis.__ends;
      globalThis.__ends = null;
      // The painted frame whose row stood farthest from where the reader's scroll alone put it.
      const put = before === null ? null : before + scrolled;
      let farthest = null;
      for (const top of ends)
        if (farthest === null || Math.abs(top - put) > Math.abs(farthest - put)) farthest = top;
      // The list kept the held row while it still lays it out. A step can carry a row near the view's
      // top past it by the scroll alone, and the row still stands where the reader left it: Linux
      // WebKit held a row 31 px into the view and a 60 px step left it 29 px above (pli_39f42f88).
      const kept = before !== null && row.isConnected && farthest !== null;
      globalThis.__heldAt =
        row !== null && globalThis.__heldEnd?.row === row ? globalThis.__heldEnd.top : null;
      return {
        kept,
        moved: kept ? farthest - before : null,
        // How many painted frames read the held row in the step.
        painted: ends.length,
        // The held row's shape before the step and after its first frame (`watchShapes`).
        shapes,
        // Why a held row was not kept: none was in view, the list let it go, or no frame painted it.
        left: kept
          ? null
          : row === null
            ? "none"
            : row.isConnected && before !== null
              ? "unpainted"
              : "list",
        scrolled,
        fromStart: fromStart(),
        fromEnd: settled.fromEnd,
        live: scroller.dataset.live === "true",
        // The item the window ends at, which moves on as a later page lands below the reader.
        windowEnd: settled.windowEnd,
        // How many later pages have landed in the window, which only a later page moves on: the
        // agent's replies also move the window's end while it reaches the live end.
        laterLanded: settled.laterLanded,
        // Whether the window holds the live end, with no later item left for the room below it.
        holdsLiveEnd: settled.holdsLiveEnd,
        ended: log.querySelector("[data-last]") !== null,
        // Each write the list made in the step, when it came within the step and after the reader's
        // input, and how long the step took: a step longer than the scroll's rest lets what waited
        // land inside it.
        wrote,
        took: settled.took,
        rested: settled.rested,
        endRoomInView: settled.endRoomInView,
      };
    },
    { by: step, rest: REST_MS },
  );
  // The parts from the held row down whose height changed in the step, which name what moved it.
  return { ...read, below: shapes === null ? null : changedParts(shapes.from, shapes.to) };
};

/**
 * Opens the closed line nearest the view's middle, as a reader who opens one they read, holds the
 * row it stands in, and reads how far that row moved once the line's space settled.
 */
export const openInView = async (page) => {
  await watchFrameEnds(page);
  return page.evaluate(async (wait) => {
    const log = document.querySelector('[role="log"]');
    const view = log.getBoundingClientRect();
    const middle = (view.top + view.bottom) / 2;
    let button = null;
    for (const candidate of log.querySelectorAll('[aria-expanded="false"]')) {
      const box = candidate.getBoundingClientRect();
      if (box.top < view.top || box.bottom > view.bottom) continue;
      const distance = Math.abs(box.top - middle);
      if (button === null || distance < Math.abs(button.getBoundingClientRect().top - middle))
        button = candidate;
    }
    if (button === null) return null;
    const row = button.closest("[data-index]");
    globalThis.__held = row;
    // Both reads are where the browser paints the row (`watchFrameEnds`).
    const before = await globalThis.__frameEnd();
    button.click();
    await new Promise((done) => setTimeout(done, wait));
    globalThis.__heldAt = await globalThis.__frameEnd();
    return {
      expanded: button.getAttribute("aria-expanded"),
      moved: before !== null && globalThis.__heldAt !== null ? globalThis.__heldAt - before : null,
    };
  }, REST_READ_MS);
};

/** Waits `count` painted frames in the page. */
export const frames = (page, count) =>
  page.evaluate(async (left) => {
    for (let frame = 0; frame < left; frame += 1)
      await new Promise((done) => requestAnimationFrame(done));
  }, count);

/**
 * Reads up to the conversation's start, a frame at a time, until the window holds it, then
 * reconnects having missed more than a page at the live end, so the window ends before the live
 * end: the window keeps every page the reader read back, and only a reconnect leaves later pages to
 * read. Each frame's move goes after a wheel event, as a real wheel's does.
 */
export const readBackAndReconnect = (page) =>
  page.evaluate(async () => {
    const log = document.querySelector('[role="log"]');
    for (let frame = 0; frame < 600 && !globalThis.__layout.earlierHoldsStart(); frame += 1) {
      const by = log.scrollTop + log.scrollHeight - log.clientHeight;
      log.dispatchEvent(new WheelEvent("wheel", { deltaY: -by, bubbles: true }));
      log.scrollTop -= by;
      await new Promise((painted) => requestAnimationFrame(painted));
    }
    if (!globalThis.__layout.earlierHoldsStart()) return false;
    globalThis.__layout.earlierReconnect();
    return !globalThis.__layout.earlierHoldsLiveEnd();
  });
