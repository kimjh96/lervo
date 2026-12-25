// A full window of the main area harness that keeps taking items: it stays at its live end
// with nobody scrolling, and a reader who wheels up slowly leaves it.
/* global requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { FOLLOWED_MS } from "./live-end-arrivals.mjs";

/** Just under what a window keeps (`MAX_WINDOW_ITEMS`), so the items that arrive fill it. */
const NEARLY_FULL = 580;
/** Lines of several heights: what each corrects the scroll by as it is measured is what tells. */
const KINDS = ["tool", "reply", "tool", "message"];
/** How long each frame is held, as on a busy Mac: the page then hears of a scroll late. */
const HELD_MS = 25;
/** Less than a held frame, so some frames bring one item and some two. */
const ARRIVES_MS = 20;
/** What arrives with nobody scrolling: enough to fill the window and drop as many rows again. */
const QUIET_ARRIVALS = 160;
/** One pixel each, as slow as a wheel turns. */
const SLOW_WHEELS = 5;
const SLOW_WHEEL_PX = 1;
const FIRST_ARRIVAL = 70_000;

/** Brings an item in every `ARRIVES_MS`, each frame held, for `count` items or until told to stop. */
const startArrivals = (page, count) =>
  page.evaluate(
    ([kinds, held, every, first, most]) => {
      const arrivals = { count: 0, going: true };
      globalThis.__arrivals = arrivals;
      const timer = setInterval(() => {
        if (arrivals.count >= most) arrivals.going = false;
        if (!arrivals.going) return clearInterval(timer);
        const kind = kinds[arrivals.count % kinds.length];
        globalThis.__mainArea.arrive(kind, first + arrivals.count);
        arrivals.count += 1;
      }, every);
      const hold = () => {
        if (!arrivals.going) return;
        const from = performance.now();
        while (performance.now() - from < held);
        requestAnimationFrame(hold);
      };
      requestAnimationFrame(hold);
    },
    [KINDS, HELD_MS, ARRIVES_MS, FIRST_ARRIVAL, count],
  );

/** Whether the view still follows its live end, and how far above that end it stands. */
const endOf = (page) =>
  page.locator('[role="log"]').evaluate((log) => ({
    follows: log.dataset.live !== undefined,
    above: log.scrollHeight - log.clientHeight - log.scrollTop,
  }));

const openNearlyFull = async (page, theme) => {
  await page.evaluate(
    ([items, shown]) => globalThis.__mainArea.show(items, shown),
    [NEARLY_FULL, theme],
  );
  await page.waitForTimeout(FOLLOWED_MS);
};

/** Each check by its name. */
export const fullWindowChecks = (theme) => [
  [
    `a full window stays at its live end with nobody scrolling as items keep arriving, in ${theme}`,
    async (page) => {
      await openNearlyFull(page, theme);
      await startArrivals(page, QUIET_ARRIVALS);
      await page.waitForFunction(() => !globalThis.__arrivals.going);
      await page.waitForTimeout(FOLLOWED_MS);
      const { follows, above } = await endOf(page);
      assert.ok(follows, `${theme}: the view stopped following its live end`);
      assert.ok(above < 1, `${theme}: the view rests ${above} px above the end`);
    },
  ],
  [
    `a reader who wheels up ${SLOW_WHEEL_PX} px at a time leaves a full window that keeps taking items, in ${theme}`,
    async (page) => {
      await openNearlyFull(page, theme);
      await page.locator('[role="log"]').hover();
      await startArrivals(page, Infinity);
      for (let sent = 0; sent < SLOW_WHEELS; sent += 1) {
        await page.mouse.wheel(0, -SLOW_WHEEL_PX);
        await page.waitForTimeout(HELD_MS);
      }
      // Read while items still arrive: once they stop, a wheel the list held back shows by itself.
      const { follows } = await endOf(page);
      await page.evaluate(() => {
        globalThis.__arrivals.going = false;
      });
      await page.waitForTimeout(FOLLOWED_MS);
      const { above } = await endOf(page);
      assert.ok(!follows, `${theme}: the view still followed after ${SLOW_WHEELS} wheels up`);
      assert.ok(above >= 1, `${theme}: the view was taken back to the end`);
    },
  ],
];
