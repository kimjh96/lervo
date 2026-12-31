// A key that scrolls the conversation up moves it also where the list would write its scroll before
// or during the key's own: as the earlier rows of an opened conversation land, as a message arrives
// at the live end, and as another agent's first message has the rows above name their speakers.
// WebKit ends a key's scroll at any such write, and the key was lost.
// A wheel that follows a key keeps the rows above measured ahead of it.
/* global document, addEventListener, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { ROWS } from "./live-end-arrivals.mjs";
import { endOf } from "./live-end-full-window.mjs";
import { scrollDrawn, settle } from "./page-settle.mjs";

/** Enough rows above the first view that they land in several lots. */
const LANDING_ITEMS = 580;
/** A landed lot makes the list longer by more than this, in px; an entrance at the end by less. */
const LANDED_PX = 500;
/** Just past the 150 ms without a scroll after which the list rests and the next lot lands. */
const RESTS_AFTER_MS = 152;
/** Few enough that all have landed soon. */
const ROOMY = 100;
/** Between the key and its first scroll, which came 17 to 38 ms after it. */
const ARRIVES_AFTER_MS = 4;
const ARRIVAL_SEED = 90_000;
/** Where another agent's first message joins: among the last of `NAMED` rows. */
const NAMED = 40;
const JOINS_AT = 38.5;
/** Past the whole scroll of a key, in ms, by the clock of the frames that draw it. */
const SCROLLED_MS = 700;
/** How far a key's scroll has gone, in px, when the page stops drawing: well short of half a view. */
const STOPS_DRAWING_AT_PX = 100;
/** Until when after the key it draws nothing: past `SCROLLED_MS`, so a wait of that long ends first. */
const DRAWS_AGAIN_AFTER_MS = SCROLLED_MS + 300;
/** Most of the page a Page Up scrolls, which is a little less than the view. */
const MOST_OF_VIEW = 0.5;

/** Enough rows that a wheel turned for `WHEELED_MS` does not reach the first. */
const WHEELED_PAST = 300;
const WHEEL_PX = 24;
const WHEELS_EVERY_MS = 12;
const WHEELED_MS = 1_500;
/** A turn by which the list is long told of the wheel's scroll. */
const MID_WHEEL = 25;
/** Past a key's scroll: before, WebKit itself draws what is left of it over a wheel, by a turn. */
const KEY_OVER_MS = 400;
/** Within this the rows above a settled view are all measured, four a frame. */
const MEASURED_MS = 1_500;
/** Long past any scroll of the key, whose list then rests. */
const LONG_AFTER_MS = 1_000;
/** More than rounding moves a row between two frames. */
const MOVED_PX = 2;

const focusList = (page) =>
  page.locator('[role="log"]').evaluate((log) => log.focus({ preventScroll: true }));

/**
 * Waits for a lot to land, then has the page busy as it hears the next key, until the list has been
 * without a scroll for long enough that the next lot is due. That lot then lands before any frame
 * can show the key's scroll, as on a busy Mac by chance.
 */
const holdNextKeyUntilRest = (page) =>
  page.evaluate(
    ([landed, rests]) =>
      new Promise((resolve) => {
        const log = document.querySelector('[role="log"]');
        const before = log.scrollHeight;
        let scrolledAt = 0;
        log.addEventListener("scroll", () => {
          scrolledAt = performance.now();
          if (log.scrollHeight > before + landed) resolve();
        });
        const hold = () => {
          while (performance.now() < scrolledAt + rests);
        };
        addEventListener("keydown", hold, { once: true });
      }),
    [LANDED_PX, RESTS_AFTER_MS],
  );

/**
 * Has the page draw nothing from the middle of the next key's scroll until `DRAWS_AGAIN_AFTER_MS`
 * after the key. A runner does so by chance: one drew no frame for 640 ms there (pli_7ebb261c).
 */
const stopDrawingMidScroll = (page) =>
  page.evaluate(
    ([gone, until]) => {
      const log = document.querySelector('[role="log"]');
      const from = log.scrollTop;
      addEventListener(
        "keydown",
        () => {
          const pressed = performance.now();
          const scrolled = () => {
            if (from - log.scrollTop < gone) return;
            log.removeEventListener("scroll", scrolled);
            while (performance.now() < pressed + until);
          };
          log.addEventListener("scroll", scrolled);
        },
        { once: true },
      );
    },
    [STOPS_DRAWING_AT_PX, DRAWS_AGAIN_AFTER_MS],
  );

/** Presses Page Up and fails unless the view went up and stopped following its end. */
const pageUpLeaves = async (page, theme) => {
  await page.keyboard.press("PageUp");
  await scrollDrawn(page, '[role="log"]', SCROLLED_MS);
  const { follows, above } = await endOf(page);
  const view = await page.locator('[role="log"]').evaluate((log) => log.clientHeight);
  assert.ok(!follows, `${theme}: the view still followed after Page Up, ${above} px above the end`);
  assert.ok(
    above >= view * MOST_OF_VIEW,
    `${theme}: Page Up left the view ${above} px above the end, of a view of ${view} px`,
  );
};

/** Notes the frames from `after` ms on in which a row in view went up, against a wheel that turns up. */
const watchRowsAgainstWheel = (page, after) =>
  page.evaluate(
    ([from, least]) => {
      const log = document.querySelector('[role="log"]');
      const against = (globalThis.__against = []);
      const start = performance.now();
      let was = new Map();
      const read = () => {
        const { top } = log.getBoundingClientRect();
        const now = new Map();
        for (const row of log.querySelectorAll("[data-index]"))
          now.set(row, row.getBoundingClientRect().top - top);
        const at = performance.now() - start;
        let most = 0;
        for (const [row, place] of now)
          if (was.has(row) && place > 0 && place < log.clientHeight)
            most = Math.max(most, was.get(row) - place);
        if (at >= from && most > least) against.push(Math.round(most));
        was = now;
        requestAnimationFrame(read);
      };
      requestAnimationFrame(read);
    },
    [after, MOVED_PX],
  );

/** Presses Page Up, then turns the wheel up `later` ms after it. Another agent joins at its `joinsAt`th turn. */
const wheelAfterKey = (theme, later, joinsAt) => async (page) => {
  await page.evaluate(
    ([count, shown]) => globalThis.__mainArea.show(count, shown),
    [WHEELED_PAST, theme],
  );
  await page.evaluate(() => globalThis.__mainArea.nameAgents());
  await settle(page);
  // Until no row above waits to be measured: only then does nobody ask whether the key's scroll runs.
  await page.waitForTimeout(MEASURED_MS);
  const box = await page.locator('[role="log"]').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await focusList(page);
  await page.keyboard.press("PageUp");
  await page.waitForTimeout(later);
  await watchRowsAgainstWheel(page, Math.max(0, KEY_OVER_MS - later));
  const end = Date.now() + WHEELED_MS;
  for (let turn = 0; Date.now() < end; turn += 1) {
    if (turn === joinsAt)
      await page.evaluate((at) => globalThis.__mainArea.join(at), WHEELED_PAST - 1.5);
    await page.mouse.wheel(0, -WHEEL_PX);
    await page.waitForTimeout(WHEELS_EVERY_MS);
  }
  const { above } = await endOf(page);
  assert.ok(
    above > box.height,
    `${theme}: the key and the wheel left the view only ${above} px above the end`,
  );
  const against = await page.evaluate(() => globalThis.__against);
  assert.deepEqual(against, [], `${theme}: rows in view went against the wheel, by these px`);
};

/** Shows a conversation at rest at its end, whose agents a second one's first message names. */
const showNamed = async (page, theme) => {
  await page.evaluate(([count, shown]) => globalThis.__mainArea.show(count, shown), [NAMED, theme]);
  await page.evaluate(() => globalThis.__mainArea.nameAgents());
  await settle(page);
  await focusList(page);
};

/** Where a line lands that comes right above the last row that ends above the view, for `joinAndLand`. */
const ABOVE_VIEW = "above the view";

/**
 * Brings another agent's message as the item `place` puts it, and waits for the frame that makes the
 * list longer.
 */
const joinAndLand = (page, place) =>
  page.evaluate(
    ([rows, landsAt, aboveView]) => {
      const log = document.querySelector('[role="log"]');
      const { top } = log.getBoundingClientRect();
      const above = [...document.querySelectorAll(rows)].filter(
        (row) => row.getBoundingClientRect().bottom <= top,
      );
      const last = Math.max(...above.map((row) => Number(row.dataset.index)));
      // The harness's agent writes every other row, from the second, and only its rows take a name.
      const at = landsAt === aboveView ? last - (last % 2 === 1 ? 0 : 1) - 0.5 : landsAt;
      const before = log.scrollHeight;
      globalThis.__mainArea.join(at);
      return new Promise((resolve) => {
        const read = () => (log.scrollHeight > before ? resolve() : requestAnimationFrame(read));
        read();
      });
    },
    [ROWS, place, ABOVE_VIEW],
  );

/** Each check by its name. */
export const keyScrollChecks = (theme) => [
  [
    `Page Up moves an opened conversation whose earlier rows still land, in ${theme}`,
    async (page) => {
      await page.evaluate(
        ([count, shown]) => globalThis.__mainArea.show(count, shown),
        [LANDING_ITEMS, theme],
      );
      await focusList(page);
      await holdNextKeyUntilRest(page);
      await pageUpLeaves(page, theme);
    },
  ],
  [
    `Page Up is read once the page has drawn it, though it draws nothing for a while, in ${theme}`,
    async (page) => {
      await page.evaluate(
        ([count, shown]) => globalThis.__mainArea.show(count, shown),
        [ROOMY, theme],
      );
      await settle(page);
      await focusList(page);
      await stopDrawingMidScroll(page);
      await pageUpLeaves(page, theme);
    },
  ],
  [
    `Page Up leaves the live end though a message arrives ${ARRIVES_AFTER_MS} ms after it, in ${theme}`,
    async (page) => {
      await page.evaluate(
        ([count, shown]) => globalThis.__mainArea.show(count, shown),
        [ROOMY, theme],
      );
      await settle(page);
      await focusList(page);
      await page.evaluate(
        ([delay, seed]) => {
          const arrive = () =>
            setTimeout(() => globalThis.__mainArea.arrive("message", seed), delay);
          addEventListener("keydown", arrive, { once: true });
        },
        [ARRIVES_AFTER_MS, ARRIVAL_SEED],
      );
      await pageUpLeaves(page, theme);
    },
  ],
  [
    `Page Up moves the view as another agent's first message joins, in ${theme}`,
    async (page) => {
      await showNamed(page, theme);
      await page.evaluate((at) => globalThis.__mainArea.join(at), JOINS_AT);
      await pageUpLeaves(page, theme);
    },
  ],
  // The key comes once the row has landed, so what opens above the view would do so as its scroll runs.
  [
    `Page Up moves the view once another agent's first message has landed, in ${theme}`,
    async (page) => {
      await showNamed(page, theme);
      await joinAndLand(page, JOINS_AT);
      await pageUpLeaves(page, theme);
    },
  ],
  [
    `Page Up moves the view once another agent's late message has landed above it, in ${theme}`,
    async (page) => {
      await showNamed(page, theme);
      await joinAndLand(page, ABOVE_VIEW);
      await pageUpLeaves(page, theme);
    },
  ],
  [
    `a wheel right after Page Up moves the rows its own way as another agent joins, in ${theme}`,
    wheelAfterKey(theme, 0, 0),
  ],
  [
    `a wheel long after Page Up moves the rows its own way as another agent joins, in ${theme}`,
    wheelAfterKey(theme, LONG_AFTER_MS, MID_WHEEL),
  ],
];
