// The layout check's long conversation, read back through its earlier pages (ADE motion,
// "Following the stream"; pli_8ba71878). A reader who scrolls up sees each row move by exactly
// what they scrolled, while earlier pages land above them and rows mount and are measured: a row
// that moves by anything else is the view jumping under the reader. Each step turns the wheel up
// once and reads, a frame later, where the row the reader holds stands, until the reader reaches
// the conversation's start and no page is left to land.
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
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
 * Reads the scroller and the row the reader holds: the row given by `globalThis.__held`, or the
 * row nearest the viewport's middle when that one left the view.
 */
const read = (page, settle) =>
  page.evaluate(async (frames) => {
    const log = document.querySelector('[role="log"]');
    let scroller = log;
    while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
      scroller = scroller.parentElement;
    for (let frame = 0; frame < frames; frame += 1)
      await new Promise((done) => requestAnimationFrame(done));
    // A frame's animations advance before its frame callbacks, and a row measured anew is kept in
    // place only after layout, before the paint: the read waits for the painted frame, or it saw
    // a space that grew in that frame before the view kept the reader's row.
    await new Promise((done) => setTimeout(done));
    const view = scroller.getBoundingClientRect();
    let row = globalThis.__held;
    let top = row?.isConnected === true ? row.getBoundingClientRect().top : null;
    const kept = top !== null && top >= view.top && top <= view.bottom - 40;
    if (!kept) {
      const middle = (view.top + view.bottom) / 2;
      row = null;
      for (const candidate of log.querySelectorAll("[data-index]")) {
        const box = candidate.getBoundingClientRect();
        if (box.bottom < view.top || box.top > view.bottom) continue;
        if (row === null || Math.abs(box.top - middle) < Math.abs(top - middle)) {
          row = candidate;
          top = box.top;
        }
      }
      globalThis.__held = row;
    }
    return {
      top,
      kept,
      scrollTop: scroller.scrollTop,
      box: { x: view.left + view.width / 2, y: view.top + view.height / 2 },
    };
  }, settle);

/** Turns the wheel up step by step and names each step whose held row moved but by the scroll. */
const scrollUp = async (page) => {
  const strays = [];
  let before = await read(page, 1);
  await page.mouse.move(before.box.x, before.box.y);
  let steps = 0;
  let waited = 0;
  for (; steps < STEPS && waited < WAITS; steps += 1) {
    await page.mouse.wheel(0, -STEP_PX);
    const after = await read(page, 1);
    const scrolled = before.scrollTop - after.scrollTop;
    if (after.kept) {
      const moved = after.top - before.top;
      // The row moves down by what the view scrolled up, less what was added above it and kept.
      if (Math.abs(moved - Math.min(STEP_PX, before.scrollTop)) >= STILL_PX)
        strays.push({
          step: steps,
          moved: Math.round(moved * 10) / 10,
          scrolled: Math.round(scrolled * 10) / 10,
        });
    }
    waited = after.scrollTop === 0 ? waited + 1 : 0;
    before = after;
  }
  return { strays, steps, scrollTop: before.scrollTop };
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
      result.scrollTop,
      0,
      `the reader did not reach the start: ${JSON.stringify({ ...result, strays: strays.slice(0, 12) })}`,
    );
    assert.deepEqual(
      strays.slice(0, 12),
      [],
      `the held row strayed from the scroll in ${String(strays.length)} of ${String(result.steps)} steps`,
    );
  },
};
