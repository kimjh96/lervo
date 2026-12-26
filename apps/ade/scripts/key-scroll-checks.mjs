// A key that scrolls the conversation up moves it also where the list would write its scroll before
// the key's own scroll shows: as the earlier rows of an opened conversation land, and as a message
// arrives at the live end. WebKit ends a key's scroll at any such write, and the key was lost.
/* global document, addEventListener -- handed to the page */
import assert from "node:assert/strict";

import { endOf } from "./live-end-full-window.mjs";
import { settle } from "./page-settle.mjs";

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
/** Past the whole scroll of a key, in ms. */
const SCROLLED_MS = 700;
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

/** Presses Page Up and fails unless the view went up and stopped following its end. */
const pageUpLeaves = async (page, theme) => {
  await page.keyboard.press("PageUp");
  await page.waitForTimeout(SCROLLED_MS);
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
];
