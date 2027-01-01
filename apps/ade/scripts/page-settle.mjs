// When a harness page has settled: nothing it started still moves toward an end, and nothing it
// set to happen later is still due. A check that read a page after a fixed real time read it
// unsettled on a loaded runner: 800 ms let a view still rise into place, 3 px low (#1451, CI run
// 48008348747). Settling is therefore counted in what the page still has to do, never in time.
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** Frames in a row with nothing left to do, the frames a list takes to place itself at its end. */
export const QUIET_FRAMES = 10;
/** How long a page may take to settle before the check names what it still waits for. */
const SETTLE_LIMIT_MS = 10_000;
/** The same for a page whose list has thousands of rows to measure, a few in each frame. */
export const MEASURING_LIMIT_MS = 40_000;
/** The latest a page may plan to show or take off a thing: past every motion and its fallback. */
const CHANGING_WITHIN_MS = 1500;

/**
 * Counts the page's timers from its first script on, so `settle` sees a change the page set to
 * happen later, such as a line that dwells before it leaves (`motion.duration.dwell`). Call it
 * before the page opens.
 *
 * `__holdTimers` keeps the timers that come due from running until the function it answers is
 * called, which runs them in the order they came due. A scene whose reader moves by painted frames
 * holds them, so that a slow machine cannot run a timer before the moment the scene is about. Given
 * `over`, it holds only those set for later than that many ms, and the others run on time.
 */
export function watchTimers(page) {
  return page.addInitScript(() => {
    const due = new Map();
    const held = new Map();
    let holding = Infinity;
    const set = globalThis.setTimeout;
    const clear = globalThis.clearTimeout;
    globalThis.setTimeout = (run, delay = 0, ...rest) => {
      if (typeof run !== "function") return set(run, delay, ...rest);
      const fire = () => {
        due.delete(id);
        run(...rest);
      };
      const id = set(() => {
        if (Number(delay) > holding) held.set(id, fire);
        else fire();
      }, delay);
      due.set(id, performance.now() + Number(delay));
      return id;
    };
    globalThis.clearTimeout = (id) => {
      due.delete(id);
      held.delete(id);
      clear(id);
    };
    globalThis.__holdTimers = (over = -1) => {
      holding = over;
      return () => {
        holding = Infinity;
        for (const [id, fire] of held) {
          held.delete(id);
          fire();
        }
      };
    };
    globalThis.__dueTimers = (within) =>
      [...due.values()].filter((at) => at <= performance.now() + within).length;
  });
}

/**
 * Gives the page `__until(met, what)`, which waits frame by frame until `met` answers true. What
 * never comes fails the check after `SETTLE_LIMIT_MS`, naming `what`, instead of holding it for good
 * (pli_b05b49a2). Call it before the page opens.
 */
export function boundWaits(page, limit = SETTLE_LIMIT_MS) {
  return page.addInitScript((limit) => {
    globalThis.__until = async (met, what) => {
      const start = performance.now();
      while (!met()) {
        if (performance.now() - start > limit)
          throw new Error(`waited ${limit} ms in vain for ${what}`);
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    };
  }, limit);
}

/**
 * Waits until no animation with an end still runs and no timer is due within `within`, for
 * `QUIET_FRAMES` frames in a row. A breath or a sweep, which never ends, does not count, nor does
 * a timer or an animation's end set past `within`. A page that still has work after `limit` fails,
 * naming it.
 */
export async function settle(page, { limit = SETTLE_LIMIT_MS, within = SETTLE_LIMIT_MS } = {}) {
  const left = await page.evaluate(
    ([quietFrames, limit, within]) =>
      new Promise((resolve, reject) => {
        if (globalThis.__dueTimers === undefined) {
          reject(new Error("settle needs watchTimers before the page opens"));
          return;
        }
        const start = performance.now();
        let quiet = 0;
        const work = () => {
          const moving = document
            .getAnimations()
            .filter(
              (animation) =>
                animation.playState === "running" &&
                animation.effect?.getComputedTiming().endTime - (animation.currentTime ?? 0) <=
                  within,
            )
            .map(
              (animation) =>
                animation.animationName ?? animation.transitionProperty ?? "an animation",
            );
          const timers = globalThis.__dueTimers(within);
          return timers === 0 ? moving : [...moving, `${timers} timers`];
        };
        const frame = () => {
          const now = work();
          quiet = now.length === 0 ? quiet + 1 : 0;
          if (quiet >= quietFrames) resolve([]);
          else if (performance.now() - start > limit) resolve(now);
          else requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }),
    [QUIET_FRAMES, limit, within],
  );
  if (left.length > 0)
    throw new Error(`the page has not settled after ${limit} ms: ${left.join(", ")}`);
}

/**
 * Asserts that nothing `selector` matches is left once the page has settled after `how`. A leaving
 * takes its element off the page in the frame that ends it, so a page that draws slowly keeps the
 * element longer without holding on to it: a limit of 1.5 s of real time failed a refusal that
 * left by itself as soon as the page drew again (pli_111c8df7). What the page itself puts off past
 * `CHANGING_WITHIN_MS`, by a timer or a longer motion, is not waited for, so an element that leaves
 * late fails as one that never leaves does.
 */
export async function goneOnceSettled(page, selector, how) {
  await settle(page, { within: CHANGING_WITHIN_MS });
  assert.equal(await page.locator(selector).count(), 0, `${selector} stayed after ${how}`);
}

/**
 * Asserts that something `selector` matches is there once the page has settled after `how`. As in
 * `goneOnceSettled`, a page that draws slowly is waited for, and what the page puts off past
 * `CHANGING_WITHIN_MS` is not, so an element that comes late fails as one that never comes does.
 */
export async function thereOnceSettled(page, selector, how) {
  await settle(page, { within: CHANGING_WITHIN_MS });
  assert.ok((await page.locator(selector).count()) > 0, `${selector} was not there after ${how}`);
}

/**
 * Waits until the page has drawn a scroll of `selector` that lasts at most `lasts` ms from now to
 * its end: a frame that long after, and the element as far above its end in `QUIET_FRAMES` frames in
 * a row from there. The page knows the place of its last frame only. A runner that drew no frame for
 * 640 ms was read halfway through a Page Up once 700 ms of real time were over (pli_7ebb261c). A
 * scroll that something ended stands still too, so it is read where it stopped.
 */
export function scrollDrawn(page, selector, lasts) {
  return page.evaluate(
    ([scrolled, lasts, quietFrames, limit]) =>
      new Promise((resolve, reject) => {
        const element = document.querySelector(scrolled);
        const start = performance.now();
        let below = null;
        let quiet = 0;
        const frame = () => {
          const now = element.scrollHeight - element.scrollTop;
          const passed = performance.now() - start;
          quiet = passed >= lasts && now === below ? quiet + 1 : 0;
          below = now;
          if (quiet >= quietFrames) resolve();
          else if (passed > limit) reject(new Error(`${scrolled} still scrolls after ${limit} ms`));
          else requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }),
    [selector, lasts, QUIET_FRAMES, SETTLE_LIMIT_MS],
  );
}
