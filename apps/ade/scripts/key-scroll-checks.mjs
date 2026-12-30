// A key that scrolls the conversation up moves it also where the list would write its scroll before
// or during the key's own: as the earlier rows of an opened conversation land, as a message arrives
// at the live end, and as another agent's first message has the rows above name their speakers.
// WebKit ends a key's scroll at any such write, and the key was lost.
/* global document, addEventListener -- handed to the page */
import assert from "node:assert/strict";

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
      await page.evaluate(
        ([count, shown]) => globalThis.__mainArea.show(count, shown),
        [NAMED, theme],
      );
      await page.evaluate(() => globalThis.__mainArea.nameAgents());
      await settle(page);
      await focusList(page);
      await page.evaluate((at) => globalThis.__mainArea.join(at), JOINS_AT);
      await pageUpLeaves(page, theme);
    },
  ],
];
