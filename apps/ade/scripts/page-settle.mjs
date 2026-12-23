// When a harness page has settled: nothing it started still moves toward an end, and nothing it
// set to happen later is still due. A check that read a page after a fixed real time read it
// unsettled on a loaded runner: 800 ms let a view still rise into place, 3 px low (#1451, CI run
// 48008348747). Settling is therefore counted in what the page still has to do, never in time.
/* global document, requestAnimationFrame -- handed to the page */

/** Frames in a row with nothing left to do, the frames a list takes to place itself at its end. */
export const QUIET_FRAMES = 10;
/** How long a page may take to settle before the check names what it still waits for. */
const SETTLE_LIMIT_MS = 10_000;
/** The same for a page whose list has thousands of rows to measure, a few in each frame. */
export const MEASURING_LIMIT_MS = 40_000;

/**
 * Counts the page's timers from its first script on, so `settle` sees a change the page set to
 * happen later, such as a line that dwells before it leaves (`motion.duration.dwell`). Call it
 * before the page opens.
 */
export function watchTimers(page) {
  return page.addInitScript(() => {
    const due = new Map();
    const set = globalThis.setTimeout;
    const clear = globalThis.clearTimeout;
    globalThis.setTimeout = (run, delay = 0, ...rest) => {
      if (typeof run !== "function") return set(run, delay, ...rest);
      const id = set(() => {
        due.delete(id);
        run(...rest);
      }, delay);
      due.set(id, performance.now() + Number(delay));
      return id;
    };
    globalThis.clearTimeout = (id) => {
      due.delete(id);
      clear(id);
    };
    globalThis.__dueTimers = (within) =>
      [...due.values()].filter((at) => at <= performance.now() + within).length;
  });
}

/**
 * Waits until no animation with an end still runs and no timer is due within the limit, for
 * `QUIET_FRAMES` frames in a row. A breath or a sweep, which never ends, does not count, nor does
 * a timer set past `SETTLE_LIMIT_MS`. A page that still has work after `limit` fails, naming it.
 */
export async function settle(page, limit = SETTLE_LIMIT_MS) {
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
                animation.effect?.getComputedTiming().endTime !== Infinity,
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
    [QUIET_FRAMES, limit, SETTLE_LIMIT_MS],
  );
  if (left.length > 0)
    throw new Error(`the page has not settled after ${limit} ms: ${left.join(", ")}`);
}
