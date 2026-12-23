// The reading checks in the main area harness: a reader wheels up from the live end through a
// history whose earlier pages land late, without a pause, to its first row. A row in view only comes
// down, by what was wheeled. The list of `aa642a150` measured a landed page's rows one by one as the
// reader came to them; each was shorter than its estimate, WebKit takes no correction while the wheel
// runs, and their sum was written at the top, so the rows went back up (pli_68ce27a5).
/* global document, IntersectionObserver, MutationObserver, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { MEASURING_LIMIT_MS, QUIET_FRAMES } from "./page-settle.mjs";

/** The rows in the flow of the view; one laid aside to be measured is not seen. */
const ROWS = '[role="log"] [data-index]:not([data-aside])';
/** The app's own font, and one whose lines break elsewhere, so no estimate fits both. */
const FONTS = { "the app's font": null, Verdana: "Verdana" };
/**
 * The history's pages, and how many of them the list opens with. The reader wheels once the list
 * rests, so the opening's rows are measured (`measure-above.ts`).
 */
const READINGS = {
  "through pages that land late": { pages: 3, loaded: 1 },
  // A row shorter than the room above the first one, where a reader at the top waits for the page.
  "through late pages that end with a short reply": { pages: 3, loaded: 1, closing: "Done." },
  "through a full window": { pages: 6, loaded: 6 },
  // Other agents' items land between rows already measured, which then name their speaker.
  "through a full window that other agents joined": { pages: 6, loaded: 6, joining: 2 },
};
/** How long after the list asks for a page it lands, in ms. */
const LATE_MS = 400;
/** The messages of the conversation the history replaces. */
const SHOWN_FIRST = 100;
/** One wheel event, about one a frame, and the most of them the history can take. */
const WHEEL_PX = 240;
const WHEEL_GAP_MS = 12;
const WHEELS_MOST = 1000;
/** How long rows are followed after the last wheel event, in ms: past the virtualizer's wait. */
const FOLLOWED_MS = 500;
/** A gentle scroll, and for how many frames it goes on once a page has arrived. */
const GENTLE_PX = 4;
const GENTLE_FRAMES = 30;
/** How many views from the top the reader slows down: within the reach that asks for a page. */
const ASKS_WITHIN = 2.5;
/** Fewer rows than a page brings, and more than stand above the reader before it lands. */
const PAGE_ROWS_FEWEST = 50;
/** Pages the window lets go of at least half of once the view goes to the live end. */
const FAR_PAGES = 14;
const FAR_WHEEL_PX = 1200;
/** How long the view is followed as it goes there from the history's first row, in ms. */
const JUMP_MS = 1000;
/** The window's sizes before and after it is made narrower, so most rows break into more lines. */
const WIDE = { width: 1200, height: 700 };
const NARROW = { width: 820, height: 700 };
/** How many frames a waiting page is measured for before that: past the rows the reader starts under. */
const WAITING_FRAMES = 20;
/** The rows of a landed page a reader starts under, and how many wheel events they read up. */
const READ_FROM = 80;
const READ_WHEELS = 40;
/** How far a row may go back up, in px: a scroll rests on whole pixels. */
const BACK_TOLERANCE = 1;

/**
 * Follows where each row is painted, frame by frame, and keeps each move against the wheel, and each
 * length the list had.
 */
const followRows = (page) =>
  page.evaluate((rows) => {
    const seen = { back: [], frames: 0, lengths: [] };
    globalThis.__readSeen = seen;
    const end = document.querySelector("[data-list-end]");
    let before = new Map();
    const follow = () => {
      const observer = new IntersectionObserver((entries) => {
        observer.disconnect();
        const now = new Map(
          entries
            // A row the list let go of in this frame has no box.
            .filter(({ boundingClientRect }) => boundingClientRect.height > 0)
            .map(({ target, boundingClientRect }) => [target, boundingClientRect.top]),
        );
        const moves = [...now]
          .filter(([row]) => before.has(row))
          .map(([row, top]) => top - before.get(row));
        const back = -Math.min(0, ...moves);
        if (back > 0) seen.back.push(back);
        before = now;
        seen.frames += 1;
        if (seen.lengths.at(-1) !== end.offsetTop) seen.lengths.push(end.offsetTop);
        requestAnimationFrame(follow);
      });
      for (const row of document.querySelectorAll(rows)) observer.observe(row);
    };
    requestAnimationFrame(follow);
  }, ROWS);

/**
 * Waits until the list mounts and drops no row for `QUIET_FRAMES` frames in a row: it measures the
 * rows of a full window a few in each frame, which neither a timer nor an animation tells of.
 */
const measured = (page) =>
  page.evaluate(
    ([quietFrames, limit]) =>
      new Promise((resolve, reject) => {
        const start = performance.now();
        let quiet = 0;
        const observer = new MutationObserver(() => (quiet = 0));
        observer.observe(document.querySelector('[role="log"]'), {
          childList: true,
          subtree: true,
        });
        const frame = () => {
          quiet += 1;
          if (quiet > quietFrames) resolve(observer.disconnect());
          else if (performance.now() - start > limit)
            reject(new Error(`the list still measures rows after ${limit} ms`));
          else requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }),
    [QUIET_FRAMES, MEASURING_LIMIT_MS],
  );

/** Whether every page has landed and the view stands at the list's top. */
const standsAtStart = (page) =>
  page.evaluate(
    () =>
      globalThis.__mainArea.readWhole() && document.querySelector('[role="log"]').scrollTop === 0,
  );

/** The index in the list of the first row in view, which a page that lands above it moves up. */
const indexInView = (page) =>
  page.evaluate((rows) => {
    const top = document.querySelector('[role="log"]').getBoundingClientRect().top;
    const inView = [...document.querySelectorAll(rows)].find(
      (row) => row.getBoundingClientRect().bottom > top,
    );
    return Number(inView.dataset.index);
  }, ROWS);

/**
 * Reads up in every frame until the history's last page has been there for `frames` frames, does
 * `meanwhile` still reading, and tells the row they stood at as the scroll stopped, how near the top
 * they came, and the longest wait between two scrolls: either lands the page early. The page
 * scrolls itself: the wait between two wheel events sent from here grows with the machine's load,
 * past the 150 ms the virtualizer takes for a rest, and the page then lands as it should.
 */
async function readsPastArrival(page, frames, meanwhile = () => {}) {
  await page.evaluate(
    ([quick, gentle, asksWithin]) => {
      const view = document.querySelector('[role="log"]');
      const reading = {
        arrived: 0,
        stops: false,
        last: performance.now(),
        longest: 0,
        views: Infinity,
      };
      globalThis.__reading = reading;
      const read = () => {
        if (reading.stops) return;
        const now = performance.now();
        reading.longest = Math.max(reading.longest, now - reading.last);
        reading.last = now;
        // Quickly until the list asks for the page, then gently past the time it arrives.
        const views = view.scrollTop / view.clientHeight;
        const asked = views < asksWithin;
        reading.views = Math.min(reading.views, views);
        view.scrollBy(0, asked ? -gentle : -quick);
        if (globalThis.__mainArea.readWhole()) reading.arrived += 1;
        requestAnimationFrame(read);
      };
      requestAnimationFrame(read);
    },
    [WHEEL_PX, GENTLE_PX, ASKS_WITHIN],
  );
  await page.waitForFunction((least) => globalThis.__reading.arrived >= least, frames);
  await meanwhile();
  return page.evaluate((rows) => {
    globalThis.__reading.stops = true;
    const view = document.querySelector('[role="log"]');
    const top = view.getBoundingClientRect().top;
    const row = [...document.querySelectorAll(rows)].find(
      (each) => each.getBoundingClientRect().bottom > top,
    );
    return {
      index: Number(row.dataset.index),
      views: globalThis.__reading.views,
      longest: Math.round(globalThis.__reading.longest),
    };
  }, ROWS);
}

/** Waits until the page above the reader has landed, which moves the rows in view up the list. */
const landed = (page) =>
  page.waitForFunction(
    ([rows, fewest]) => Number(document.querySelector(rows)?.dataset.index) > fewest,
    [ROWS, PAGE_ROWS_FEWEST],
  );

/**
 * A page that arrives while the wheel runs lands once it rests (`page-landing.ts`). It landed at
 * once, and the frame that measured its rows took 46 to 53 ms of a scroll (pli_3376eb5c). The list's
 * length does not tell it: the virtualizer writes that at rest whenever the page lands.
 */
const landsAtRest = (settle) => [
  "a page that arrives while the wheel runs lands once the wheel rests, and moves no row",
  async (page) => {
    await page.evaluate((shown) => globalThis.__mainArea.show(shown, "light"), SHOWN_FIRST);
    await settle(page);
    await page.locator('[role="log"]').hover();
    await page.evaluate((history) => globalThis.__mainArea.readBack(...history), [2, LATE_MS, 1]);
    await settle(page);
    await measured(page);
    await followRows(page);
    const { index, views, longest } = await readsPastArrival(page, GENTLE_FRAMES);
    assert.ok(views > 1, `the reader came within a view of the top (${views} views)`);
    assert.ok(
      index < PAGE_ROWS_FEWEST,
      `the page landed while the wheel ran (row ${index}; the longest wait between two scrolls was ${longest} ms)`,
    );
    await landed(page);
    await page.waitForTimeout(FOLLOWED_MS);
    const { back } = await page.evaluate(() => globalThis.__readSeen);
    assert.ok(Math.max(0, ...back) <= BACK_TOLERANCE, `rows went back up ${back.join(", ")} px`);
  },
];

/** The view as each frame paints it until `ms` have passed: its rows, and its distance from the end. */
const followView = (page, ms) =>
  page.evaluate(
    ([rows, limit]) =>
      new Promise((resolve) => {
        const view = document.querySelector('[role="log"]');
        const frames = [];
        const start = performance.now();
        const frame = () => {
          const { top, bottom } = view.getBoundingClientRect();
          const inView = [...document.querySelectorAll(rows)].filter((row) => {
            const box = row.getBoundingClientRect();
            return box.height > 0 && box.bottom > top && box.top < bottom;
          });
          const fromEnd = view.scrollHeight - view.clientHeight - view.scrollTop;
          frames.push({ rows: inView.length, fromEnd });
          if (performance.now() - start > limit) resolve(frames);
          else requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
        globalThis.__mainArea.send(1);
      }),
    [ROWS, ms],
  );

/**
 * A message sent from the first row of a long history goes to the live end, and the window lets go
 * of the pages before it. The list stood then at less than half the distance written, took that for
 * the place from before the write, and went back to the top with no row in view on the way.
 */
const goesFar = (settle) => [
  "a message sent from the top of a long history shows at the live end, with rows in every frame",
  async (page) => {
    await page.evaluate((shown) => globalThis.__mainArea.show(shown, "light"), SHOWN_FIRST);
    await settle(page);
    await page.evaluate((history) => globalThis.__mainArea.readBack(...history), [FAR_PAGES, 0, 1]);
    await page.locator('[role="log"]').hover();
    let reached = false;
    for (let wheels = 0; wheels < WHEELS_MOST && !reached; wheels += 1) {
      await page.mouse.wheel(0, -FAR_WHEEL_PX);
      await page.waitForTimeout(WHEEL_GAP_MS);
      reached = await standsAtStart(page);
    }
    assert.ok(reached, "the reader is not at the start of the history");
    await settle(page);
    const frames = await followView(page, JUMP_MS);
    const empty = frames.filter(({ rows }) => rows === 0).length;
    assert.equal(empty, 0, `${empty} of ${frames.length} frames showed no row`);
    const { fromEnd } = frames.at(-1);
    assert.ok(fromEnd <= BACK_TOLERANCE, `the view rests ${fromEnd} px above the live end`);
  },
];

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
    for (let wheels = 0; wheels < WHEELS_MOST; wheels += 1) {
      if ((await indexInView(page)) <= READ_FROM) break;
      await page.mouse.wheel(0, -WHEEL_PX);
      await page.waitForTimeout(WHEEL_GAP_MS);
    }
    await settle(page);
    await measured(page);
    await followRows(page);
    for (let wheels = 0; wheels < READ_WHEELS; wheels += 1) {
      await page.mouse.wheel(0, -WHEEL_PX);
      await page.waitForTimeout(WHEEL_GAP_MS);
    }
    await page.waitForTimeout(FOLLOWED_MS);
    const { back, lengths } = await page.evaluate(() => globalThis.__readSeen);
    assert.ok(Math.max(0, ...back) <= BACK_TOLERANCE, `rows went back up ${back.join(", ")} px`);
    assert.equal(
      lengths.length,
      1,
      `the list's length changed as it was read: ${lengths.join(", ")} px`,
    );
  },
];

/** The reading checks, each reading in each font; `settle` waits for the page to rest. */
export function readingChecks(settle) {
  const readings = Object.entries(READINGS).flatMap(
    ([reading, { pages, loaded, closing, joining }]) =>
      Object.entries(FONTS).map(([name, family]) => [
        `rows never go back up while a reader wheels up ${reading}, in ${name}`,
        async (page) => {
          if (family !== null)
            await page.addStyleTag({ content: `* { font-family: ${family} !important; }` });
          await page.evaluate((shown) => globalThis.__mainArea.show(shown, "light"), SHOWN_FIRST);
          await settle(page);
          await page.locator('[role="log"]').hover();
          await page.evaluate(
            (history) => globalThis.__mainArea.readBack(...history),
            [pages, LATE_MS, loaded, closing],
          );
          await settle(page);
          if (joining !== undefined) {
            await page.evaluate((agents) => globalThis.__mainArea.joinPages(agents), joining);
            await settle(page);
          }
          await measured(page);
          await followRows(page);
          let wheels = 0;
          let reached = false;
          while (wheels < WHEELS_MOST && !reached) {
            await page.mouse.wheel(0, -WHEEL_PX);
            await page.waitForTimeout(WHEEL_GAP_MS);
            wheels += 1;
            reached = await standsAtStart(page);
          }
          await page.waitForTimeout(FOLLOWED_MS);
          assert.ok(reached, `the reader is not at the start after ${wheels} wheels`);
          const { back, frames, lengths } = await page.evaluate(() => globalThis.__readSeen);
          const far = back.filter((px) => px > BACK_TOLERANCE);
          assert.equal(
            far.length,
            0,
            `rows went back up ${far.length} times in ${frames} frames: ${far.map((px) => px.toFixed(1)).join(", ")} px`,
          );
          // Each change is a correction the virtualizer writes once the wheel rests; in the app's
          // WebKit the write drops the first event of the next flick.
          if (loaded === pages)
            assert.equal(
              lengths.length,
              1,
              `rows already measured changed the list's length ${lengths.length - 1} times: ${lengths.join(", ")} px`,
            );
        },
      ]),
  );
  return [...readings, landsAtRest(settle), goesFar(settle), landsAtNewWidth(settle)];
}
