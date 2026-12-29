// A reader of the main area harness's conversation: wheels or scrolls up through its history, and
// follows where each row is painted on the way. The reading checks and the resize checks share it.
/* global cancelAnimationFrame, document, IntersectionObserver, MutationObserver, requestAnimationFrame -- handed to the page */
import { MEASURING_LIMIT_MS, QUIET_FRAMES } from "./page-settle.mjs";

/** The rows in the flow of the view; one laid aside to be measured is not seen. */
export const ROWS = '[role="log"] [data-index]:not([data-aside])';
/** How long after the list asks for a page it lands, in ms. */
export const LATE_MS = 400;
/** The messages of the conversation the history replaces. */
export const SHOWN_FIRST = 100;
/** One wheel event, about one a frame. */
export const WHEEL_PX = 240;
export const WHEEL_GAP_MS = 12;
/**
 * How many frames the page may draw while a reader who scrolls on comes no farther from the live
 * end: 1.5 s of them at 60 a second. Frames and not time, for a page only moves in them: a page
 * whose frames were held back, so that it drew 22 in 2.5 s, had not stopped the reader
 * (pli_1a1e9719).
 */
export const STALLED_FRAMES = 90;
/** How long the page may take to draw those frames before the reader counts as stopped, in ms. */
const STALLED_LIMIT_MS = MEASURING_LIMIT_MS;
/** How long rows are followed after the last wheel event, in ms: past the virtualizer's wait. */
export const FOLLOWED_MS = 500;
/** A gentle scroll, in px a frame. */
const GENTLE_PX = 4;
/** How many views from the top the reader slows down: within the reach that asks for a page. */
const ASKS_WITHIN = 2.5;
/** Fewer rows than a page brings, and more than stand above the reader before it lands. */
export const PAGE_ROWS_FEWEST = 50;
/** How far a row may go back up, in px: a scroll rests on whole pixels. */
export const BACK_TOLERANCE = 1;

/**
 * Follows where each row is painted, frame by frame, and keeps each move against the wheel, and each
 * length the list had.
 */
export const followRows = (page) =>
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
export const measured = (page) =>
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
export const standsAtStart = (page) =>
  page.evaluate(
    () =>
      globalThis.__mainArea.readWhole() && document.querySelector('[role="log"]').scrollTop === 0,
  );

/**
 * Wheels up by `px` at a time until `arrived` answers so, and tells whether it did and after how
 * many wheels. It gives up on a reader who stands still for `STALLED_FRAMES` frames, not after a
 * number of wheels or a time: a page lands over a number of frames, and CI drew too few of them in
 * 1000 wheels, and in 1.5 s, for a reader who never stopped.
 */
export async function wheelsUntil(page, arrived, px = WHEEL_PX) {
  let wheels = 0;
  let farthest = 0;
  let since = { frame: 0, at: performance.now() };
  const drawn = await countFrames(page);
  try {
    while (!(await arrived())) {
      await page.mouse.wheel(0, -px);
      await page.waitForTimeout(WHEEL_GAP_MS);
      wheels += 1;
      const { fromEnd, frame } = await drawn.evaluate((counted) => {
        const view = document.querySelector('[role="log"]');
        return { fromEnd: view.scrollHeight - view.scrollTop, frame: counted.frames };
      });
      if (fromEnd > farthest) {
        farthest = fromEnd;
        since = { frame, at: performance.now() };
      } else if (
        frame - since.frame > STALLED_FRAMES ||
        performance.now() - since.at > STALLED_LIMIT_MS
      )
        return { reached: await arrived(), wheels };
    }
    return { reached: true, wheels };
  } finally {
    await drawn.evaluate((counted) => cancelAnimationFrame(counted.next));
    await drawn.dispose();
  }
}

/** Counts the frames the page draws, until its `next` is cancelled. */
const countFrames = (page) =>
  page.evaluateHandle(() => {
    const counted = { frames: 0, next: 0 };
    const frame = () => {
      counted.frames += 1;
      counted.next = requestAnimationFrame(frame);
    };
    counted.next = requestAnimationFrame(frame);
    return counted;
  });

/** The index in the list of the first row in view, which a page that lands above it moves up. */
export const indexInView = (page) =>
  page.evaluate((rows) => {
    const top = document.querySelector('[role="log"]').getBoundingClientRect().top;
    const inView = [...document.querySelectorAll(rows)].find(
      (row) => row.getBoundingClientRect().bottom > top,
    );
    return Number(inView.dataset.index);
  }, ROWS);

/**
 * Reads up in every frame until the first page asked for has been there for `frames` frames, does
 * `meanwhile` still reading, and tells the row they stood at as the scroll stopped, how near the top
 * they came, and the longest wait between two scrolls: either lands the page early. The page
 * scrolls itself: the wait between two wheel events sent from here grows with the machine's load,
 * past the 150 ms the virtualizer takes for a rest, and the page then lands as it should.
 */
export async function readsPastArrival(page, frames, meanwhile = () => {}) {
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
        if (globalThis.__mainArea.pagesRead().come > 0) reading.arrived += 1;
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
export const landed = (page) =>
  page.waitForFunction(
    ([rows, fewest]) => Number(document.querySelector(rows)?.dataset.index) > fewest,
    [ROWS, PAGE_ROWS_FEWEST],
  );
