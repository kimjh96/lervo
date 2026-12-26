// The resize checks in the main area harness: a row's height holds only for the width it was
// measured at, so a reader who wheels up after the window became narrower sees no row go back up.
/* global document, Element, MutationObserver -- handed to the page */
import assert from "node:assert/strict";

import {
  BACK_TOLERANCE,
  FOLLOWED_MS,
  followRows,
  indexInView,
  LATE_MS,
  landed,
  measured,
  PAGE_ROWS_FEWEST,
  readsPastArrival,
  SHOWN_FIRST,
  standsAtStart,
  WHEEL_GAP_MS,
  WHEEL_PX,
  wheelsUntil,
} from "./history-reader.mjs";

/** The window's sizes before and after it is made narrower, so most rows break into more lines. */
const WIDE = { width: 1200, height: 700 };
const NARROW = { width: 820, height: 700 };
/** How many frames a waiting page is measured for before that: past the rows the reader starts under. */
const WAITING_FRAMES = 20;
/** The rows of a landed page a reader starts under, and how many wheel events they read up. */
const READ_FROM = 80;
const READ_WHEELS = 40;
/** Pages that fill the window, all loaded, and the row a reader partway up them stands at. */
const FULL_PAGES = 6;
const PARTWAY_ROW = 300;
/** Where a reader stands near the start, and where they jump down to, as shares of the scroll. */
const NEAR_START = 0.02;
const JUMPS_TO = 0.7;

/** The most rows above the view that one frame may measure (`ROWS_A_FRAME` in `measure-above.ts`). */
const MEASURED_MOST = 4;

/** Counts the rows laid aside to be measured from now on: all of them, and the most in one task. */
const countAside = (page) =>
  page.evaluate(() => {
    const seen = { all: 0, most: 0 };
    globalThis.__asideSeen = seen;
    new MutationObserver((changes) => {
      const added = changes
        .flatMap(({ addedNodes }) => [...addedNodes])
        .filter((node) => node instanceof Element && node.matches("[data-aside]")).length;
      seen.all += added;
      seen.most = Math.max(seen.most, added);
    }).observe(document.querySelector('[role="log"]'), { childList: true, subtree: true });
  });

/** That rows were measured again since `countAside`, a few in each frame. */
async function measuredAgain(page) {
  const { all, most } = await page.evaluate(() => globalThis.__asideSeen);
  assert.ok(all > MEASURED_MOST, `only ${all} rows above the view were measured again`);
  assert.ok(most <= MEASURED_MOST, `one frame measured ${most} rows above the view`);
}

/** Puts the view at a share of the list's scroll at once, as a drag of the scroll bar does. */
const jumpsTo = (page, share) =>
  page.evaluate((at) => {
    const view = document.querySelector('[role="log"]');
    view.scrollTop = Math.round((view.scrollHeight - view.clientHeight) * at);
  }, share);

/** Wheels up `wheels` times. */
async function wheelsUp(page, wheels) {
  for (let wheel = 0; wheel < wheels; wheel += 1) {
    await page.mouse.wheel(0, -WHEEL_PX);
    await page.waitForTimeout(WHEEL_GAP_MS);
  }
}

/** That no row went back up since `followRows`, and that the list stayed as long as it was. */
async function movedNoRow(page) {
  await page.waitForTimeout(FOLLOWED_MS);
  const { back, lengths } = await page.evaluate(() => globalThis.__readSeen);
  const far = back.filter((px) => px > BACK_TOLERANCE);
  assert.equal(far.length, 0, `rows went back up ${far.map((px) => px.toFixed(1)).join(", ")} px`);
  assert.equal(
    lengths.length,
    1,
    `the list's length changed ${lengths.length - 1} times as it was read: ${lengths.join(", ")} px`,
  );
}

/**
 * A page whose rows were measured as it waited lands with the heights of the window's width. The
 * window is made narrower once they are, and the reader reads up through that page alone.
 */
const landsAtNewWidth = (settle) => [
  "a page that waited while the window became narrower moves no row as it is read",
  async (page) => {
    await page.setViewportSize(WIDE);
    await page.evaluate((shown) => globalThis.__mainArea.show(shown, "light"), SHOWN_FIRST);
    await settle(page);
    await page.locator('[role="log"]').hover();
    await page.evaluate((history) => globalThis.__mainArea.readBack(...history), [2, LATE_MS, 1]);
    await settle(page);
    await measured(page);
    const { index } = await readsPastArrival(page, WAITING_FRAMES, () =>
      page.setViewportSize(NARROW),
    );
    assert.ok(index < PAGE_ROWS_FEWEST, `the page landed before the resize ended (row ${index})`);
    await landed(page);
    await settle(page);
    await measured(page);
    const start = await wheelsUntil(page, async () => (await indexInView(page)) <= READ_FROM);
    assert.ok(start.reached, `the reader stopped before row ${READ_FROM}`);
    await settle(page);
    await measured(page);
    await followRows(page);
    await wheelsUp(page, READ_WHEELS);
    await movedNoRow(page);
  },
];

/** Shows a full window at the wide size, its rows measured, with the reader at the live end. */
async function showsFullWindow(page, settle) {
  await page.setViewportSize(WIDE);
  await page.evaluate((shown) => globalThis.__mainArea.show(shown, "light"), SHOWN_FIRST);
  await settle(page);
  await page.locator('[role="log"]').hover();
  await page.evaluate(
    (history) => globalThis.__mainArea.readBack(...history),
    [FULL_PAGES, 0, FULL_PAGES],
  );
  await settle(page);
  await measured(page);
}

/**
 * A full window whose rows were measured before the window became narrower. The list trusted those
 * heights, and corrected each row as the reader came to it (pli_e2c8fe42).
 */
const readsAtNewWidth = (settle, from, goes) => [
  `rows measured before the window became narrower move no row as they are read, from ${from}`,
  async (page) => {
    await showsFullWindow(page, settle);
    assert.ok(await goes(page), `the reader is not at ${from}`);
    await settle(page);
    await measured(page);
    await countAside(page);
    await page.setViewportSize(NARROW);
    await settle(page);
    await measured(page);
    await measuredAgain(page);
    await followRows(page);
    const { reached, wheels } = await wheelsUntil(page, () => standsAtStart(page));
    assert.ok(reached, `the reader stopped before the start after ${wheels} wheels`);
    await movedNoRow(page);
  },
];

/**
 * The rows below a reader near the start as the window became narrower. They are above the view once
 * the reader jumps down, and were all measured in the frame of the jump: 383 of them.
 */
const jumpsAtNewWidth = (settle) => [
  "rows passed by a jump down after the window became narrower are measured a few in each frame",
  async (page) => {
    await showsFullWindow(page, settle);
    await jumpsTo(page, NEAR_START);
    await settle(page);
    await measured(page);
    await page.setViewportSize(NARROW);
    await settle(page);
    await measured(page);
    await countAside(page);
    await jumpsTo(page, JUMPS_TO);
    await settle(page);
    await measured(page);
    await measuredAgain(page);
    await followRows(page);
    await wheelsUp(page, READ_WHEELS);
    await movedNoRow(page);
  },
];

/** The resize checks; `settle` waits for the page to rest. */
export const resizeChecks = (settle) => [
  landsAtNewWidth(settle),
  readsAtNewWidth(settle, "the live end", () => true),
  readsAtNewWidth(settle, "partway up", async (page) => {
    const { reached } = await wheelsUntil(
      page,
      async () => (await indexInView(page)) <= PARTWAY_ROW,
    );
    return reached;
  }),
  jumpsAtNewWidth(settle),
];
