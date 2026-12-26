// A full window of the main area harness that keeps taking items: it stays at its live end
// with nobody scrolling, and a reader who wheels up slowly leaves it. A reader whose wheel
// goes back down before any scroll showed it is still followed.
/* global document, requestAnimationFrame, WheelEvent -- handed to the page */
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
/** Far from full: a window that keeps every row, so only the reader moves the view off its end. */
const ROOMY = 100;
/** Up a little and back down. The browser dropped both, so neither moves the view. */
const DROPPED_WHEELS = [-1, 1];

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

/** Brings an item in and, in the first frame its row has opened a little, tells of `wheels`. */
const wheelAsRowOpens = (page, kind, seed, wheels) =>
  page.evaluate(
    ([shown, at, turns]) =>
      new Promise((resolve) => {
        const log = document.querySelector('[role="log"]');
        const before = log.scrollHeight;
        globalThis.__mainArea.arrive(shown, at);
        const opening = () => {
          if (log.scrollHeight <= before) return requestAnimationFrame(opening);
          for (const deltaY of turns)
            log.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true }));
          resolve();
        };
        requestAnimationFrame(opening);
      }),
    [kind, seed, wheels],
  );

const openWith = async (page, items, theme) => {
  await page.evaluate(([count, shown]) => globalThis.__mainArea.show(count, shown), [items, theme]);
  await page.waitForTimeout(FOLLOWED_MS);
};

/** Each check by its name. */
export const fullWindowChecks = (theme) => [
  [
    `a full window stays at its live end with nobody scrolling as items keep arriving, in ${theme}`,
    async (page) => {
      await openWith(page, NEARLY_FULL, theme);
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
      await openWith(page, NEARLY_FULL, theme);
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
  [
    `a reader who wheels up a little and back down as a row opens is still followed, in ${theme}`,
    async (page) => {
      await openWith(page, ROOMY, theme);
      for (const [at, kind] of KINDS.entries()) {
        await wheelAsRowOpens(page, kind, FIRST_ARRIVAL + at, DROPPED_WHEELS);
        await page.waitForTimeout(FOLLOWED_MS);
        const { follows, above } = await endOf(page);
        assert.ok(follows, `${theme}: a ${kind} left the reader behind, ${above} px above the end`);
        assert.ok(above < 1, `${theme}: the view rests ${above} px above the end after a ${kind}`);
      }
    },
  ],
];
