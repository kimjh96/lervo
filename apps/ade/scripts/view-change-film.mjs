// Films a change of conversation frame by frame, on a page as fast as it is, one that renders late, or
// one that is held up. `view-wait-checks.mjs` judges what the frames show.
/* global document, getComputedStyle, MutationObserver, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { ENDED } from "./main-area-page.mjs";

/**
 * Rows that wait for words or copies come anyway after this long, and the check says what never
 * came. A film that waits as long for a crossing ends there, and fails: the changes after it were
 * never made.
 */
const GIVEN_UP_MS = 5_000;
/**
 * Read on until what left is gone and nothing shown has changed for this long, so that a busy page,
 * which crosses late, is read to its end too.
 */
const FOLLOWED_MS = 500;
/** How many frames a busy page paints before it renders what it was asked to. */
const RENDERS_LATE_BY = 3;
/** How long a busy page is held up at a time, again and again, so that rows come past the wait. */
export const HELD_UP_MS = 180;
/** The first hold comes this long after it is asked for, so that the first change has begun. */
const FIRST_HELD_MS = 100;
/** What a held page gets between two holds, for a frame or a timer that is due. */
const LET_GO_MS = 5;
/** How finely a crossing is sought for the place where the next change comes. */
const SEEK_MS = 5;

/**
 * Makes each change of `steps`, and reads each frame from the first on: how much shows of the copies
 * that stand or leave, and of the conversation itself by its number of rows. A step brings its rows
 * `readyMs` after it, never, once the copies read below `readyBelow`, or once the words read
 * `readyWords`, within `GIVEN_UP_MS`; the next step follows `nextMs` after it, or as the crossing
 * begins, put where the copies read below `nextBelow`. Waited for by frames, a page that drew none
 * for as long as the crossing takes never showed that place (run 53126065789).
 */
export async function followChanges(page, theme, steps) {
  const frames = await page.evaluate(
    ([mode, steps, count, follows, patience, seek]) =>
      new Promise((done) => {
        const chain = (element) => {
          let opacity = getComputedStyle(element).visibility === "hidden" ? 0 : 1;
          for (let box = element; box !== null; box = box.parentElement)
            opacity *= Number(getComputedStyle(box).opacity);
          return opacity;
        };
        const shows = (log) =>
          log.querySelector("[data-index]") !== null &&
          getComputedStyle(log.firstElementChild).visibility !== "hidden"
            ? chain(log)
            : 0;
        const read = () => {
          const views = [...document.querySelector("main [data-views]").children];
          const of = (inert) =>
            views
              .filter((view) => view.hasAttribute("inert") === inert)
              .flatMap((view) => [...view.querySelectorAll('[role="log"]')])
              .reduce((sum, log) => sum + shows(log), 0);
          const words = views
            .flatMap((view) => [...view.querySelectorAll('p[role="status"]')])
            .reduce((sum, line) => sum + chain(line), 0);
          const view = views.find(
            (one) => !one.hasAttribute("inert") && one.querySelector("header"),
          );
          const parts = ["header", '[data-glass="card"] textarea'].map((part) => {
            const element = view?.querySelector(part) ?? null;
            return element === null ? 0 : chain(element);
          });
          return { old: of(true), now: of(false), words, parts };
        };
        const start = performance.now();
        const frames = [];
        let step = -1;
        let ready = false;
        let began = start;
        let ended = null;
        let drawn = "";
        let changed = start;
        // `since` is when the change of this step was made.
        const tell = (now, shown) => {
          const since = Math.round(began - start);
          frames.push({ at: Math.round(now - start), since, step, ready, ...shown });
        };
        const bring = () => {
          if (steps[step].fails === true) globalThis.__mainArea.failChange();
          else globalThis.__mainArea.deliver(count + step);
          ready = true;
          if (step === steps.length - 1) ended = performance.now();
        };
        const next = () => {
          step += 1;
          ready = false;
          began = performance.now();
          const { readyMs, nextMs } = steps[step];
          globalThis.__mainArea.change(`view ${step}`, mode);
          if (readyMs !== undefined) setTimeout(bring, readyMs);
          if (nextMs !== undefined) setTimeout(next, nextMs);
        };
        const frame = () => {
          const now = performance.now();
          const shown = read();
          if (JSON.stringify(shown) !== drawn) {
            drawn = JSON.stringify(shown);
            changed = now;
          }
          tell(now, shown);
          const { readyBelow, readyWords, nextBelow } = steps[step];
          const late = performance.now() - began > patience;
          if (nextBelow !== undefined && late) return done(frames);
          const given = (readyBelow ?? readyWords) !== undefined && late;
          if (!ready && (shown.old < readyBelow || shown.words >= readyWords || given)) bring();
          const rested = shown.old === 0 && now - Math.max(ended, changed) > follows;
          if (ended !== null && (rested || now - ended > patience)) done(frames);
          else requestAnimationFrame(frame);
        };
        const place = document.querySelector("main [data-views]");
        // Told in the task of the commit that starts the crossing, before any time passes on it.
        new MutationObserver(() => {
          const { nextBelow } = steps[step];
          if (nextBelow === undefined || !ready) return;
          if (place.querySelector(":scope > [data-enter]:not([data-leaving])") === null) return;
          const motions = place
            .getAnimations({ subtree: true })
            .filter(({ effect }) => effect.getComputedTiming().endTime < Infinity);
          const end = Math.max(...motions.map(({ effect }) => effect.getComputedTiming().endTime));
          for (let time = 0; time < end && read().old >= nextBelow; time += seek)
            for (const motion of motions) motion.currentTime = time;
          tell(performance.now(), read());
          next();
        }).observe(place, { subtree: true, attributeFilter: ["data-enter"] });
        next();
        requestAnimationFrame(frame);
      }),
    [theme, steps, ENDED, FOLLOWED_MS, GIVEN_UP_MS, SEEK_MS],
  );
  const made = frames.at(-1).step + 1;
  assert.equal(
    made,
    steps.length,
    `${theme}: ${made} of ${steps.length} changes were made, since no crossing was told within ${GIVEN_UP_MS} ms`,
  );
  return frames;
}

/**
 * Has the page paint `RENDERS_LATE_BY` frames before it renders each update, as a busy one does now
 * and then. React's scheduler asks for its turn by a message.
 */
export const renderLate = (page) =>
  page.evaluate((frames) => {
    const post = MessagePort.prototype.postMessage;
    globalThis.__posted = post;
    MessagePort.prototype.postMessage = function (...message) {
      const after = (left) =>
        left === 0
          ? post.apply(this, message)
          : requestAnimationFrame(() => {
              after(left - 1);
            });
      after(frames);
    };
  }, RENDERS_LATE_BY);

export const renderAtOnce = (page) =>
  page.evaluate(() => {
    MessagePort.prototype.postMessage = globalThis.__posted;
  });

/** Holds the page up for `HELD_UP_MS` at a time until `ms` have passed, as a busy machine does. */
export const holdUp = (page, ms) =>
  page.evaluate(
    ([each, all, first, between]) => {
      const until = performance.now() + all;
      const hold = () => {
        const end = performance.now() + each;
        while (performance.now() < end);
        if (performance.now() < until) setTimeout(hold, between);
      };
      setTimeout(hold, first);
    },
    [HELD_UP_MS, ms, FIRST_HELD_MS, LET_GO_MS],
  );
