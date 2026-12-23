// The live end's checks in the main area harness: what arrives there (`live-end-arrivals.mjs`), what
// joins or lands away from it, a dock and a window that change size, a reply that grows slowly, and
// a reader who leaves the end or sends a message from far above it.
/* global document, IntersectionObserver, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { arrivalChecks, DOWN_TOLERANCE, FOLLOWED_MS, ROWS } from "./live-end-arrivals.mjs";

/**
 * Follows one row for `FOLLOWED_MS` while `change`, a call of the harness's page and its
 * arguments, changes the list's rows. `back` px above the end is where the reader stands: the row
 * followed is the first in view there, and the newest at the end. Answers the row's farthest move
 * between any two painted frames, how far the list then ends from the view's end, and how many rows
 * it gained.
 */
const followChange = (page, [call, ...args], back) =>
  page.evaluate(
    ([rows, name, given, up, during]) =>
      new Promise((resolve) => {
        const log = document.querySelector('[role="log"]');
        const mounted = () => [...document.querySelectorAll(rows)];
        const newest = () => Math.max(...mounted().map((row) => Number(row.dataset.index)));
        log.scrollTop -= up;
        const tops = [];
        let followed;
        let before;
        let started;
        const follow = () => {
          new IntersectionObserver((entries, observer) => {
            observer.disconnect();
            tops.push(entries[0].boundingClientRect.top);
            if (tops.length === 1) {
              started = performance.now();
              globalThis.__mainArea[name](...given);
            }
            if (performance.now() - started < during) requestAnimationFrame(follow);
            else
              resolve({
                moved: Math.max(...tops) - Math.min(...tops),
                rest:
                  log.getBoundingClientRect().bottom -
                  log.querySelector("[data-list-end]").getBoundingClientRect().bottom,
                gained: newest() - before,
                frames: tops.length,
              });
          }).observe(followed);
        };
        // The scroll is heard, and the rows it brings are measured, before anything changes.
        setTimeout(() => {
          before = newest();
          const view = log.getBoundingClientRect();
          followed =
            up === 0
              ? mounted().at(-1)
              : mounted().find((row) => row.getBoundingClientRect().top >= view.top);
          requestAnimationFrame(follow);
        }, 300);
      }),
    [ROWS, call, args, back, FOLLOWED_MS],
  );

/**
 * Follows the room from the newest row to the message box while `text` is typed into it and then
 * cleared, so the dock grows and shrinks. Answers the least and the most room any painted frame
 * showed, and how far the message box moved.
 */
const followDock = async (page, text) => {
  await page.evaluate((rows) => {
    const field = document.querySelector("textarea");
    const seen = { rooms: [], tops: [], following: true };
    globalThis.__dockSeen = seen;
    const follow = () => {
      const newest = [...document.querySelectorAll(rows)].at(-1);
      const observer = new IntersectionObserver((entries) => {
        observer.disconnect();
        const box = (target) => entries.find((entry) => entry.target === target).boundingClientRect;
        seen.rooms.push(box(field).top - box(newest).bottom);
        seen.tops.push(box(field).top);
        if (seen.following) requestAnimationFrame(follow);
      });
      observer.observe(field);
      observer.observe(newest);
    };
    requestAnimationFrame(follow);
  }, ROWS);
  for (const typed of [text, ""]) {
    await page.locator("textarea").fill(typed);
    await page.waitForTimeout(FOLLOWED_MS);
  }
  return page.evaluate(() => {
    const { rooms, tops } = globalThis.__dockSeen;
    globalThis.__dockSeen.following = false;
    const least = Math.min(...rooms);
    return { least, most: Math.max(...rooms), moved: Math.max(...tops) - Math.min(...tops) };
  });
};

/** How a reader wheels up from the end: slower than the end's own reach at each step, and faster. */
const WHEEL_STEPS_PX = [3, 12];
const WHEEL_STEPS = 15;

/**
 * Grows a reply at the live end every frame while `act` runs. Answers how far above the end the
 * view stands once the reply has stopped.
 */
const whileGrowing = async (page, act) => {
  await page.evaluate((at) => {
    globalThis.__mainArea.arrive("growing", at);
    globalThis.__growing = true;
    const next = () => {
      if (!globalThis.__growing) return;
      globalThis.__mainArea.grow(at);
      requestAnimationFrame(next);
    };
    requestAnimationFrame(next);
  }, 10_000);
  await page.waitForTimeout(100);
  await act();
  await page.evaluate(() => {
    globalThis.__growing = false;
  });
  await page.waitForTimeout(FOLLOWED_MS);
  return page
    .locator('[role="log"]')
    .evaluate((log) => log.scrollHeight - log.clientHeight - log.scrollTop);
};

/** Every how many ms a slow reply grows by a line: past the virtualizer's wait for a scroll's end. */
const SLOW_GROWTH_MS = 200;
const SLOW_GROWTHS = 16;
/**
 * The reply grown slowly: each sentence of it adds one line at most widths. A line is 24.6 px and a
 * scroll rests on whole pixels, so a view that follows by each line's height falls behind by the
 * fraction each time; longer sentences make most of it up again.
 */
const SLOW_REPLY = 20_000;

/**
 * Grows a reply at the live end by a line every `SLOW_GROWTH_MS`, each once the scroll before it has
 * ended. Answers the farthest above the end a line left the view, read before the next one.
 */
const growSlowly = (page) =>
  page.evaluate(
    async ([at, every, times]) => {
      const log = document.querySelector('[role="log"]');
      const wait = () => new Promise((resolve) => setTimeout(resolve, every));
      globalThis.__mainArea.arrive("growing", at);
      await wait();
      let above = 0;
      for (let grown = 0; grown < times; grown += 1) {
        globalThis.__mainArea.grow(at);
        await wait();
        above = Math.max(above, log.scrollHeight - log.clientHeight - log.scrollTop);
      }
      return above;
    },
    [SLOW_REPLY, SLOW_GROWTH_MS, SLOW_GROWTHS],
  );

/** Wheels up from the live end by `step` px at a time while its reply grows every frame. */
const wheelUpWhileGrowing = async (page, step) => {
  const { x, y, width, height } = await page.locator('[role="log"]').boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  return whileGrowing(page, async () => {
    for (let sent = 0; sent < WHEEL_STEPS; sent += 1) {
      await page.mouse.wheel(0, -step);
      await page.waitForTimeout(16);
    }
  });
};

/** How a window is made shorter: each height, as much shorter than it was, in px. */
const SHORTER_PX = [140, 200, 260];

/** Makes the window shorter in steps while the reply at its live end grows every frame. */
const shortenWhileGrowing = (page) => {
  const { width, height } = page.viewportSize();
  return whileGrowing(page, async () => {
    for (const shorter of SHORTER_PX) {
      await page.setViewportSize({ width, height: height - shorter });
      await page.waitForTimeout(100);
    }
  });
};

/** How far above the end a reader reads back, in px. */
const READING_BACK = 900;

/** A conversation longer than the window keeps (`MAX_WINDOW_ITEMS`), so what is read back fills it. */
const FULL = 900;
const PAGES_UP_PX = 600;
const PAGES_UP = 12;

/**
 * Reads several pages up a full window, then sends a message.
 * Answers whether it shows above the dock, and how far above the end the view rests.
 */
const sendFromAbove = async (page, theme) => {
  await page.evaluate(([items, shown]) => globalThis.__mainArea.show(items, shown), [FULL, theme]);
  const list = page.locator('[role="log"]');
  const { x, y, width, height } = await list.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  for (let sent = 0; sent < PAGES_UP; sent += 1) {
    await page.mouse.wheel(0, -PAGES_UP_PX);
    await page.waitForTimeout(40);
  }
  await page.waitForTimeout(FOLLOWED_MS);
  const above = () => list.evaluate((log) => log.scrollHeight - log.clientHeight - log.scrollTop);
  const read = await above();
  await page.evaluate((at) => globalThis.__mainArea.send(at), 10_000);
  await page.waitForTimeout(FOLLOWED_MS);
  const shows = await page.evaluate((rows) => {
    const sent = [...document.querySelectorAll(rows)].find((row) =>
      row.textContent.includes("Message 10000"),
    );
    const dock = document.querySelector("textarea").getBoundingClientRect().top;
    return sent !== undefined && sent.getBoundingClientRect().bottom <= dock;
  }, ROWS);
  return { read, rest: await above(), shows };
};

/** Each check by its name; `open` shows the conversation of `count` items at rest at its end. */
export const liveEndChecks = (theme, count, open) => [
  ...arrivalChecks(theme, open),
  [
    `another agent's reply that joins before the newest row leaves the end in view, in ${theme}`,
    async (page) => {
      await open(page);
      const { moved, rest, gained, frames } = await followChange(page, ["join", count - 1.5], 0);
      assert.equal(gained, 1, `${theme}: the reply joined as ${gained} rows`);
      assert.ok(Math.abs(rest) < 1, `${theme}: the list ends ${rest.toFixed(2)} px off`);
      assert.ok(moved <= DOWN_TOLERANCE, `${theme}: the newest row moved ${moved} px in ${frames}`);
    },
  ],
  [
    `a dock that grows and shrinks at the live end keeps its room under the newest row, in ${theme}`,
    async (page) => {
      await open(page);
      const { least, most, moved } = await followDock(page, "a\nb\nc");
      assert.ok(moved > 20, `${theme}: the message box grew ${moved} px`);
      assert.ok(most - least < 1, `${theme}: the room went from ${least} to ${most} px`);
    },
  ],
  [
    `a reply that grows a line at a time, slowly, keeps the end in view, in ${theme}`,
    async (page) => {
      await open(page);
      const above = await growSlowly(page);
      assert.ok(above <= 1, `${theme}: a line left the view ${above} px above the end`);
    },
  ],
  ...WHEEL_STEPS_PX.map((step) => [
    `a reader who wheels up ${step} px at a time leaves a reply that grows each frame, in ${theme}`,
    async (page) => {
      await open(page);
      const above = await wheelUpWhileGrowing(page, step);
      const wheeled = step * WHEEL_STEPS;
      assert.ok(above >= wheeled, `${theme}: ${above} px above the end after ${wheeled} px up`);
    },
  ]),
  [
    `a window made shorter while a reply grows each frame keeps the end in view, in ${theme}`,
    async (page) => {
      await open(page);
      const above = await shortenWhileGrowing(page);
      assert.ok(above <= 1, `${theme}: the view rests ${above} px above the end`);
    },
  ],
  [
    `a message sent from several pages up a full window shows at the end, in ${theme}`,
    async (page) => {
      const { read, rest, shows } = await sendFromAbove(page, theme);
      assert.ok(read > 3_000, `${theme}: the reader stood ${read} px above the end`);
      assert.ok(shows, `${theme}: the sent message is out of view, ${rest} px above the end`);
      assert.ok(rest < 1, `${theme}: the view rests ${rest} px above the end`);
    },
  ],
  [
    `another agent's reply that joins below a reader leaves the row they read, in ${theme}`,
    async (page) => {
      await open(page);
      const { moved, frames } = await followChange(page, ["join", count - 1.5], READING_BACK);
      assert.ok(moved < 1, `${theme}: the row being read moved ${moved} px in ${frames} frames`);
    },
  ],
  [
    `the last page that lands under a reader at a loaded end leaves their rows, in ${theme}`,
    async (page) => {
      await open(page);
      await page.evaluate((items) => globalThis.__mainArea.hold(items, true), count);
      const { moved, gained } = await followChange(page, ["hold", count + 20, false], 0);
      assert.ok(gained > 0, `${theme}: the page brought no row`);
      assert.ok(moved < 1, `${theme}: the row being read moved ${moved} px`);
    },
  ],
];
