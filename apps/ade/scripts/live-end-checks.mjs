// The live end's checks in the main area harness: what arrives there (`live-end-arrivals.mjs`), how
// a row opens there (`live-end-row-openings.mjs`), what joins or lands away from it, a dock and a
// window that change size, a reply that grows slowly, a reader who leaves the end, and a message sent
// from far above it (`live-end-sends.mjs`).
/* global document, IntersectionObserver, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { arrivalChecks, DOWN_TOLERANCE, FOLLOWED_MS, ROWS } from "./live-end-arrivals.mjs";
import { fullWindowChecks } from "./live-end-full-window.mjs";
import { lateLineChecks } from "./late-line-checks.mjs";
import { pageLineChecks } from "./page-line-checks.mjs";
import { rowOpeningChecks } from "./live-end-row-openings.mjs";
import { sendChecks } from "./live-end-sends.mjs";

/**
 * Follows one row for `FOLLOWED_MS` while `change`, a call of the harness's page and its
 * arguments, changes the list's rows. `back` px above the end is where the reader stands: the row
 * followed is the first in view there, and the newest at the end. Answers the row's farthest move
 * between any two painted frames, how far the list then ends from the view's end, how
 * many rows it gained, and what `change` answered.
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
        let answer;
        const follow = () => {
          new IntersectionObserver((entries, observer) => {
            observer.disconnect();
            tops.push(entries[0].boundingClientRect.top);
            if (tops.length === 1) {
              started = performance.now();
              answer = globalThis.__mainArea[name](...given);
            }
            if (performance.now() - started < during) requestAnimationFrame(follow);
            else
              resolve({
                moved: Math.max(...tops) - Math.min(...tops),
                answer,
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
 * Follows the room from the newest row to the message box's card while `text` is typed into it and then
 * cleared, so the dock grows and shrinks. Answers the least and the most room any painted frame
 * showed, and how far the message box moved.
 */
const followDock = async (page, text) => {
  await page.evaluate((rows) => {
    // The card, not its field: the words stand at the card's bottom while its top edge moves.
    const card = document.querySelector("textarea").closest("form");
    const seen = { rooms: [], tops: [], following: true };
    globalThis.__dockSeen = seen;
    const follow = () => {
      const newest = [...document.querySelectorAll(rows)].at(-1);
      const observer = new IntersectionObserver((entries) => {
        observer.disconnect();
        const box = (target) => entries.find((entry) => entry.target === target).boundingClientRect;
        seen.rooms.push(box(card).top - box(newest).bottom);
        seen.tops.push(box(card).top);
        if (seen.following) requestAnimationFrame(follow);
      });
      observer.observe(card);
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

/** Notes in each frame, from the first that shows the view gone up, how far it was taken back down. */
const watchPulls = (page) =>
  page.evaluate(() => {
    const log = document.querySelector('[role="log"]');
    const pulls = [];
    globalThis.__pulls = pulls;
    let top = log.scrollTop;
    let left = false;
    const watch = () => {
      if (globalThis.__pulls !== pulls) return;
      if (log.scrollTop < top) left = true;
      else if (left && log.scrollTop > top) pulls.push(log.scrollTop - top);
      top = log.scrollTop;
      requestAnimationFrame(watch);
    };
    watch();
  });

/**
 * Wheels up from the live end by `step` px at a time. Answers each time the view was taken back
 * down meanwhile, in px.
 */
const wheelUp = async (page, step, times = WHEEL_STEPS) => {
  const { x, y, width, height } = await page.locator('[role="log"]').boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await watchPulls(page);
  for (let sent = 0; sent < times; sent += 1) {
    await page.mouse.wheel(0, -step);
    await page.waitForTimeout(16);
  }
  return page.evaluate(() => {
    const pulls = globalThis.__pulls;
    globalThis.__pulls = null;
    return pulls;
  });
};

/**
 * Scrolls up by the least a scroll can be, one px between each two frames. Wheels sent to the page
 * reach it several at a time, and those together leave the end's own reach at once. Answers each
 * time the view was taken back down meanwhile, in px.
 */
const creepUp = (page) =>
  page.evaluate(
    (steps) =>
      new Promise((resolve) => {
        const log = document.querySelector('[role="log"]');
        const pulls = [];
        const afterFrame = new MessageChannel();
        let left = steps;
        let top = Infinity;
        afterFrame.port1.onmessage = () => {
          if (log.scrollTop > top) pulls.push(log.scrollTop - top);
          if (left === 0) return resolve(pulls);
          left -= 1;
          log.scrollTop -= 1;
          top = log.scrollTop;
          requestAnimationFrame(() => afterFrame.port2.postMessage(null));
        };
        requestAnimationFrame(() => afterFrame.port2.postMessage(null));
      }),
    WHEEL_STEPS,
  );

/** How far up a reader's hand moves the view as it rests there: within the end's own reach. */
const NUDGE_PX = 2;

/**
 * Moves the view up by `NUDGE_PX`, lets the scroll come to rest, and brings a message. Answers how
 * far above the end the view stands before it and after.
 */
const arriveAfterNudge = async (page) => {
  const above = () =>
    page
      .locator('[role="log"]')
      .evaluate((log) => log.scrollHeight - log.clientHeight - log.scrollTop);
  await wheelUp(page, NUDGE_PX, 1);
  await page.waitForTimeout(FOLLOWED_MS);
  const nudged = await above();
  await page.evaluate((at) => globalThis.__mainArea.arrive("message", at), 10_000);
  await page.waitForTimeout(FOLLOWED_MS);
  return { nudged, rest: await above() };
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

/**
 * How far above the end a reader stands who has just left it, in px: past the end's own reach, at a
 * whole number of the growths below, between them, and past the first four, which the list writes in
 * one go.
 */
const JUST_ABOVE = [10, 34, 40, 60, 61, 136, 160];
/** By how much each row above the view grows, in px: by a line that names its speaker. */
const GROWN_PX = 34;
/** The least rows that grow for the list's writes to pass each of those places. */
const GROW_ABOVE = 4;

/** Each check by its name; `open` shows the conversation of `count` items at rest at its end. */
export const liveEndChecks = (theme, count, open) => [
  ...arrivalChecks(theme, open),
  ...rowOpeningChecks(theme, open),
  ...lateLineChecks(theme, open),
  ...pageLineChecks(theme, open),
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
      let pulls = [];
      const above = await whileGrowing(page, async () => {
        pulls = await wheelUp(page, step);
      });
      const wheeled = step * WHEEL_STEPS;
      assert.deepEqual(pulls, [], `${theme}: the view was taken back down, in px`);
      assert.ok(above >= wheeled, `${theme}: ${above} px above the end after ${wheeled} px up`);
    },
  ]),
  [
    `a reader who scrolls up 1 px a frame leaves a reply that grows each frame, in ${theme}`,
    async (page) => {
      await open(page);
      let pulls = [];
      const above = await whileGrowing(page, async () => {
        pulls = await creepUp(page);
      });
      assert.deepEqual(pulls, [], `${theme}: the view was taken back down, in px`);
      assert.ok(
        above >= WHEEL_STEPS,
        `${theme}: ${above} px above the end after ${WHEEL_STEPS} up`,
      );
    },
  ],
  [
    `a view nudged up ${NUDGE_PX} px at the live end follows it again once at rest, in ${theme}`,
    async (page) => {
      await open(page);
      const { nudged, rest } = await arriveAfterNudge(page);
      assert.ok(nudged >= NUDGE_PX, `${theme}: the wheel left the view ${nudged} px above the end`);
      assert.ok(rest < 1, `${theme}: the view rests ${rest} px above the end`);
    },
  ],
  [
    `a window made shorter while a reply grows each frame keeps the end in view, in ${theme}`,
    async (page) => {
      await open(page);
      const above = await shortenWhileGrowing(page);
      assert.ok(above <= 1, `${theme}: the view rests ${above} px above the end`);
    },
  ],
  ...fullWindowChecks(theme),
  ...sendChecks(theme),
  [
    `another agent's reply that joins below a reader leaves the row they read, in ${theme}`,
    async (page) => {
      await open(page);
      const { moved, frames } = await followChange(page, ["join", count - 1.5], READING_BACK);
      assert.ok(moved < 1, `${theme}: the row being read moved ${moved} px in ${frames} frames`);
    },
  ],
  // The list went down with each row above that grew before it was laid out longer, so the last of
  // those writes stopped at the old end, and the reader was thrown to the new one (pli_d6b91da0,
  // pli_fa8e56d3).
  ...JUST_ABOVE.map((above) => [
    `rows above that grow leave a reader ${above} px above the end where they read, in ${theme}`,
    async (page) => {
      await open(page);
      const { moved, answer } = await followChange(page, ["growAbove", GROWN_PX], above);
      assert.ok(answer >= GROW_ABOVE, `${theme}: only ${answer} rows above grew`);
      assert.ok(moved < 1, `${theme}: the row being read moved ${moved} px`);
    },
  ]),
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
