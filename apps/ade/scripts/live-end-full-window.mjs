// A full window of the main area harness that keeps taking items: it stays at its live end
// with nobody scrolling and keeps the rows in view as others land above, and a reader who wheels
// up slowly or presses Page Up leaves it. A reader whose wheel goes back down before any scroll
// showed it is still followed.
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
/** A seed no other item takes. */
const LINE_SEED = 69_000;
/** Enough that the list is following them, and few enough that the line before them still shows. */
const ARRIVED_BEFORE = 5;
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
/** How many items arrive together, as after a busy Mac caught up: more than a view of them. */
const TOGETHER = 24;
/** In how many frames a line has opened and the list has come to rest after it. */
const FRAMES_TO_REST = 40;
/** For how long a frame is held so that a line opens by several pixels at once. */
const OPENS_MS = 60;
/** Within how many frames the window opens, and the rows that wait land after a rest. */
const LANDS_WITHIN = 600;
/** For how many frames each lot is left before the next one. */
const FRAMES_BETWEEN = 3;
/** What arrives together, how often, and how long each frame is held meanwhile. */
const LOTS = [
  /**
   * The list writes farther than the view to reach them. The rows measured in the same frame then
   * correct it back up by more than half as far, which `4c064b6c2` read as the place the write
   * began at (pli_dc29302e).
   */
  { name: "messages", kinds: ["message"], times: 4, heldMs: 100 },
  /**
   * The list becomes shorter and longer again before the following is judged, and a view held at
   * the shorter end was judged against the longer one (pli_dc29302e).
   */
  { name: "items of every kind", kinds: ["tool", "message", "reply"], times: 6, heldMs: 0 },
];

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

/**
 * Brings `TOGETHER` items in at once, as often as the lot tells. Answers after each time whether
 * the view still follows its live end.
 */
const arriveTogether = (page, { kinds, times, heldMs }) =>
  page.evaluate(
    async ([shown, together, times, between, held, first]) => {
      const log = document.querySelector('[role="log"]');
      const heldFrame = () =>
        new Promise((resolve) => {
          requestAnimationFrame(() => {
            const from = performance.now();
            while (performance.now() - from < held);
            resolve();
          });
        });
      const followed = [];
      for (let lot = 0; lot < times; lot += 1) {
        for (let each = 0; each < together; each += 1) {
          const at = lot * together + each;
          globalThis.__mainArea.arrive(shown[at % shown.length], first + at);
        }
        for (let frames = 0; frames < between; frames += 1) await heldFrame();
        followed.push(log.dataset.live !== undefined);
      }
      return followed;
    },
    [kinds, TOGETHER, times, FRAMES_BETWEEN, heldMs, FIRST_ARRIVAL],
  );

/** Whether the view still follows its live end, and how far above that end it stands. */
export const endOf = (page) =>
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

/**
 * Opens a tool line at the live end by Shift and Space, once items arrive after it and while it
 * still shows, and tells whether it opened. The line takes the key, so the browser would scroll
 * nothing by a real one either.
 */
const openLineAsItemsArrive = async (page) => {
  await page.evaluate((at) => globalThis.__mainArea.arrive("command", at), LINE_SEED);
  await page.waitForTimeout(FOLLOWED_MS);
  await startArrivals(page, Infinity);
  return page.evaluate(
    (arrivedBefore) =>
      new Promise((resolve) => {
        const line = [...document.querySelectorAll('[role="log"] [role="button"]')].at(-1);
        const press = () => {
          if (globalThis.__arrivals.count < arrivedBefore) return requestAnimationFrame(press);
          line.dispatchEvent(
            new globalThis.KeyboardEvent("keydown", {
              key: " ",
              shiftKey: true,
              bubbles: true,
              cancelable: true,
            }),
          );
          requestAnimationFrame(() => resolve(line.getAttribute("aria-expanded")));
        };
        press();
      }),
    ARRIVED_BEFORE,
  );
};

/**
 * Opens a full window and brings a line in while the rows above are measured and wait. The scroll
 * comes to rest in the frame whose growth the list follows, so the list has written its scroll by
 * the commit that says so, and no scroll has told of it. The timers are held from before the window
 * opens, or on a quick machine every row has landed by then. Answers how many rows were in view,
 * how many of them left the document until the rows above landed, and whether those landed.
 */
const landAsListWrites = (page, theme) =>
  page.evaluate(
    async ([count, shown, restsWithin, held, landsWithin, first]) => {
      const { arrive, show } = globalThis.__mainArea;
      const frames = async (many, until = () => false) => {
        for (let passed = 0; passed < many && !until(); passed += 1)
          await new Promise(requestAnimationFrame);
      };
      const list = () => document.querySelector('[role="log"][data-live]');
      const rows = () => [...(list()?.querySelectorAll("[data-index]") ?? [])];
      const last = () => Math.max(...rows().map((row) => Number(row.dataset.index)));
      const release = globalThis.__holdTimers();
      show(count, shown);
      await frames(landsWithin, () => rows().length > 0);
      arrive("tool", first);
      await frames(restsWithin);
      const view = list().getBoundingClientRect();
      const inView = rows().filter((row) => {
        const { top, bottom } = row.getBoundingClientRect();
        return Number(row.dataset.index) >= 0 && bottom > view.top && top < view.bottom;
      });
      arrive("tool", first + 1);
      await frames(1);
      const from = performance.now();
      while (performance.now() - from < held);
      await frames(1);
      const before = last();
      release();
      await frames(landsWithin, () => last() > before);
      const left = inView.filter((row) => !row.isConnected).length;
      return { inView: inView.length, left, landed: last() > before };
    },
    [NEARLY_FULL, theme, FRAMES_TO_REST, OPENS_MS, LANDS_WITHIN, FIRST_ARRIVAL],
  );

/** Each check by its name. */
export const fullWindowChecks = (theme) => [
  [
    `the rows in view stay in the document as rows land above them while the list writes, in ${theme}`,
    async (page) => {
      const { inView, left, landed } = await landAsListWrites(page, theme);
      assert.ok(inView > 0, `${theme}: no row was in view`);
      assert.equal(left, 0, `${theme}: ${left} of ${inView} rows in view left the document`);
      assert.ok(landed, `${theme}: no row landed above the view`);
    },
  ],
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
  ...LOTS.map((lot) => [
    `a full window stays at its live end with nobody scrolling as many ${lot.name} arrive at once, in ${theme}`,
    async (page) => {
      await openWith(page, NEARLY_FULL, theme);
      const followed = await arriveTogether(page, lot);
      await page.waitForTimeout(FOLLOWED_MS);
      const { above } = await endOf(page);
      const lost = followed.filter((follows) => !follows).length;
      assert.equal(lost, 0, `${theme}: not followed after ${lost} of ${lot.times} arrivals`);
      assert.ok(above < 1, `${theme}: the view rests ${above} px above the end`);
    },
  ]),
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
    `a reader who presses Page Up leaves a full window that keeps taking items, in ${theme}`,
    async (page) => {
      await openWith(page, NEARLY_FULL, theme);
      await page.locator('[role="log"]').evaluate((log) => log.focus({ preventScroll: true }));
      await startArrivals(page, Infinity);
      await page.waitForTimeout(FOLLOWED_MS);
      await page.keyboard.press("PageUp");
      await page.waitForTimeout(FOLLOWED_MS);
      // Read while items still arrive, as each of them writes the scroll.
      const { follows, above } = await endOf(page);
      await page.evaluate(() => {
        globalThis.__arrivals.going = false;
      });
      assert.ok(!follows, `${theme}: the view still followed after Page Up`);
      assert.ok(above >= 1, `${theme}: the view was held at the end`);
    },
  ],
  [
    `a reader who opens a tool line with Shift and Space is still followed as items keep arriving, in ${theme}`,
    async (page) => {
      await openWith(page, NEARLY_FULL, theme);
      const opened = await openLineAsItemsArrive(page);
      await page.waitForTimeout(FOLLOWED_MS);
      const { follows } = await endOf(page);
      await page.evaluate(() => {
        globalThis.__arrivals.going = false;
      });
      assert.equal(opened, "true", `${theme}: Shift and Space opened no tool line`);
      assert.ok(follows, `${theme}: the view stopped following as the line opened`);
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
