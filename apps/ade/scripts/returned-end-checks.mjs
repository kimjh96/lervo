// The live end a reader comes back to while the page they asked for on leaving it lands. The
// virtualizer holds a landed page's height back while the wheel runs. A reply that grew then sent
// the view to the end before the list was as long, the browser cut the move off, and the move after
// it was counted as done: the view stood a page above its end (pli_47d28d90).
/* global document, requestAnimationFrame, WheelEvent -- handed to the page */
import assert from "node:assert/strict";

/** How far above its end the view may stand and still follow it, as `END_PX` of the list. */
const END_PX = 4;
/** The history's pages, how long after it is asked for each lands, in ms, and how many are loaded. */
const HISTORY = [8, 300, 1, "Done."];
/** How far up the reader goes before they come back, in px: enough to leave the end. */
const LEFT_PX = 60;
/** For how many frames the reply is left to arrive before the reader leaves. */
const ARRIVED_FRAMES = 30;
/** For how many frames a step is waited for, and the view is watched once the reply grew. */
const WAITED_FRAMES = 120;
const WATCHED_FRAMES = 30;

/**
 * Leaves the live end of a growing reply and comes back, with the wheel running on there until the
 * page has landed, and lets the reply grow once. Answers whether the page landed before the reader
 * was back, how much longer the page made the list, how far above its end each painted frame
 * after the growth shows the view, and in how many of them it shows no row.
 */
const comeBackAsPageLands = (page) =>
  page.evaluate(
    async ([history, leftPx, arrived, waited, watched]) => {
      const REPLY = 50_000;
      const log = document.querySelector('[role="log"]');
      const { arrive, grow, pagesRead, readBack } = globalThis.__mainArea;
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const painted = async () => {
        await frame();
        const { port1, port2 } = new MessageChannel();
        await new Promise((resolve) => {
          port1.onmessage = resolve;
          port2.postMessage(null);
        });
      };
      const until = async (holds, each = () => {}) => {
        for (let frames = 0; frames < waited && !holds(); frames += 1) {
          each();
          await frame();
        }
        return holds();
      };
      const above = () => log.scrollHeight - log.clientHeight - log.scrollTop;
      const showsRow = () => {
        const view = log.getBoundingClientRect();
        return [...log.querySelectorAll("[data-index]:not([data-aside])")].some((row) => {
          const { top, bottom } = row.getBoundingClientRect();
          return bottom > view.top && top < view.bottom;
        });
      };
      const wheel = () => log.dispatchEvent(new WheelEvent("wheel", { deltaY: 1, bubbles: true }));
      readBack(...history);
      arrive("growing", REPLY);
      for (let frames = 0; frames < arrived; frames += 1) await frame();
      log.scrollTop -= leftPx;
      const asked = await until(() => pagesRead().asked > 0);
      log.scrollTop = log.scrollHeight;
      const back = await until(() => log.dataset.live !== undefined);
      const early = pagesRead().come > 0;
      const length = log.scrollHeight;
      const come = await until(() => pagesRead().come > 0, wheel);
      wheel();
      grow(REPLY);
      const seen = [];
      let empty = 0;
      for (let frames = 0; frames < watched; frames += 1) {
        await painted();
        seen.push(Math.round(above()));
        if (!showsRow()) empty += 1;
      }
      return { asked, back, early, come, longer: log.scrollHeight - length, seen, empty };
    },
    [HISTORY, LEFT_PX, ARRIVED_FRAMES, WAITED_FRAMES, WATCHED_FRAMES],
  );

/** The check by its name; `open` shows a conversation at rest at its end. */
export const returnedEndChecks = (theme, open) => [
  [
    `a page that lands as the reader is back at the end of a growing reply keeps the end, in ${theme}`,
    async (page) => {
      await open(page);
      const { asked, back, early, come, longer, seen, empty } = await comeBackAsPageLands(page);
      assert.ok(asked && back && come && !early, `${theme}: no page landed at the end`);
      const view = await page.evaluate(() => document.querySelector('[role="log"]').clientHeight);
      assert.ok(longer > view, `${theme}: the page made the list only ${longer} px longer`);
      assert.ok(
        Math.max(...seen) <= END_PX,
        `${theme}: the view stood ${seen.join(", ")} px above its end`,
      );
      assert.equal(empty, 0, `${theme}: ${empty} frames showed no row`);
    },
  ],
];
