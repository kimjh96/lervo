// The layout check's long conversation, read back through its earlier pages (ADE motion,
// "Following the stream"; pli_8ba71878). A reader who scrolls up sees each row move by exactly
// what they scrolled, while earlier pages land above them and rows mount and are measured: a row
// that moves by anything else is the view jumping under the reader. Each step turns the wheel up
// once, moves the list by one wheel step as the wheel does, and reads in the painted frame where
// the row the reader holds stands, until the reader reaches the conversation's start and no page
// is left to land.
//
// The step moves the list itself rather than through the browser's wheel: how far one wheel turn
// scrolls, and in which frame, is the platform's (Linux WebKit scrolls it smoothly over several
// frames, macOS WebKit can apply it a frame late), so a step through `page.mouse.wheel` reads the
// platform, not the view. The wheel event still goes first, as a real wheel's does, so the view
// reads the reader's own scroll.
//
// While the reader scrolls, the list writes no scroll position of its own (pli_40fa7ee0): on macOS
// the scrolling thread owns the position during a wheel or trackpad scroll, so a write from the
// page lands a frame late or over the reader's next step, which the reader sees as stutter. The
// browser keeps the reader's place itself; each step counts the writes that are not the reader's.
/* global document, Element, getComputedStyle, requestAnimationFrame, WheelEvent -- handed to the page */
import assert from "node:assert/strict";

/** How far one wheel step scrolls, a quick wheel. */
const STEP_PX = 60;
/** How far a row may stray in a step and still read as standing still: subpixel rounding. */
const STILL_PX = 1;
/** The most steps; enough to scroll through every earlier page at `STEP_PX`. */
const STEPS = 1200;
/** Steps at the start that wait for a page still on its way before the reader stops. */
const WAITS = 10;

/**
 * One step: holds the row given by `globalThis.__held`, or the row nearest the view's middle when
 * that one left the view, turns the wheel up by `step`, and reads in the painted frame how far the
 * held row moved and how far the reader scrolled.
 */
const turn = (page, step) =>
  page.evaluate(async (by) => {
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
    if (globalThis.__writes === undefined) {
      globalThis.__writes = 0;
      const count = () => {
        if (globalThis.__reader !== true) globalThis.__writes += 1;
      };
      const top = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
      Object.defineProperty(scroller, "scrollTop", {
        configurable: true,
        get() {
          return top.get.call(this);
        },
        set(value) {
          count();
          top.set.call(this, value);
        },
      });
      for (const name of ["scroll", "scrollBy", "scrollTo"]) {
        const write = scroller[name];
        scroller[name] = function (...args) {
          count();
          return write.apply(this, args);
        };
      }
    }
    const written = globalThis.__writes;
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
    const before = row?.getBoundingClientRect().top ?? null;
    const from = scroller.scrollTop;
    const left = fromStart();
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -by, bubbles: true }));
    globalThis.__reader = true;
    scroller.scrollTop = from - by;
    globalThis.__reader = false;
    await new Promise((done) => requestAnimationFrame(done));
    // A frame's animations advance before its frame callbacks, and a row measured anew is kept in
    // place only after layout, before the paint: the read waits for the painted frame, or it saw
    // a space that grew in that frame before the view kept the reader's row.
    await new Promise((done) => setTimeout(done));
    const kept = before !== null && inView(row);
    return {
      kept,
      moved: kept ? row.getBoundingClientRect().top - before : null,
      // What the reader scrolled: one step, or what was left above them.
      scrolled: Math.min(by, left),
      fromStart: fromStart(),
      writes: globalThis.__writes - written,
    };
  }, step);

/** Turns the wheel up step by step and names each step whose held row moved but by the scroll. */
const scrollUp = async (page) => {
  const strays = [];
  const writes = [];
  let steps = 0;
  let waited = 0;
  let fromStart = null;
  for (; steps < STEPS && waited < WAITS; steps += 1) {
    const after = await turn(page, STEP_PX);
    if (after.kept && Math.abs(after.moved - after.scrolled) >= STILL_PX)
      strays.push({
        step: steps,
        moved: Math.round(after.moved * 10) / 10,
        scrolled: after.scrolled,
      });
    if (after.writes > 0) writes.push({ step: steps, writes: after.writes });
    waited = after.fromStart === 0 ? waited + 1 : 0;
    fromStart = after.fromStart;
  }
  return { strays, writes, steps, fromStart };
};

/** The checks; each opens the layout page itself. */
export const earlierChecks = {
  "a reader scrolling up through earlier pages sees rows move only by the scroll": async (page) => {
    await page.evaluate(() => globalThis.__layout.earlier());
    await page.waitForSelector('[role="log"] [data-index]');
    await page.waitForTimeout(800);
    const result = await scrollUp(page);
    const { strays } = result;
    assert.equal(
      result.fromStart,
      0,
      `the reader did not reach the start: ${JSON.stringify({ ...result, strays: strays.slice(0, 12) })}`,
    );
    assert.deepEqual(
      strays.slice(0, 12),
      [],
      `the held row strayed from the scroll in ${String(strays.length)} of ${String(result.steps)} steps`,
    );
    assert.deepEqual(
      result.writes.slice(0, 12),
      [],
      `the list wrote its own scroll position in ${String(result.writes.length)} of ${String(result.steps)} steps`,
    );
  },
};
