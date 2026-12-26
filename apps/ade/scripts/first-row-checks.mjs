// The check of the room over the conversation's first row in the main area harness. The room holds
// the place of the earlier page's failure line, and closes once nothing comes before that row. Read
// back from the page, it closed a frame after the rows had landed, and pulled the rows of a reader
// who was at the top by then up (pli_3c036421).
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { BACK_TOLERANCE, FOLLOWED_MS, followRows, ROWS, SHOWN_FIRST } from "./history-reader.mjs";
import { MEASURING_LIMIT_MS } from "./page-settle.mjs";

/** A full window that has just opened, whose rows above the view still wait, and its first words. */
const OPENED = [6, 0, 6];
const FIRST_SAYS = "Message 0 ";
/** How long after the window came the reader starts: the list stands at its end by then, in ms. */
const READS_AFTER_MS = 100;
/** How far the reader scrolls in every frame: past every row that lands in it. */
const STEP_PX = 20_000;

/** Scrolls to the top in every frame until the conversation's first row is there. */
const readToFirst = (page) =>
  page.evaluate(
    ([rows, step, says, limit]) =>
      new Promise((resolve) => {
        const view = document.querySelector('[role="log"]');
        const start = performance.now();
        const frame = () => {
          view.scrollBy(0, -step);
          const landed = document.querySelector(rows)?.textContent.includes(says) ?? false;
          if (landed && view.scrollTop === 0) return resolve(true);
          if (performance.now() - start > limit) return resolve(false);
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }),
    [ROWS, STEP_PX, FIRST_SAYS, MEASURING_LIMIT_MS],
  );

/** The check by its name; `settle` waits for the page to rest. */
export const firstRowChecks = (settle) => [
  [
    "the room over the first row closes as that row lands, and moves no row of a reader at the top",
    async (page) => {
      await page.evaluate((shown) => globalThis.__mainArea.show(shown, "light"), SHOWN_FIRST);
      await settle(page);
      await page.evaluate((history) => globalThis.__mainArea.readBack(...history), OPENED);
      await page.waitForTimeout(READS_AFTER_MS);
      await followRows(page);
      assert.ok(await readToFirst(page), "the conversation's first row never came");
      await page.waitForTimeout(FOLLOWED_MS);
      const { back, frames } = await page.evaluate(() => globalThis.__readSeen);
      const far = back.filter((px) => px > BACK_TOLERANCE);
      assert.equal(
        far.length,
        0,
        `rows went back up ${far.length} times in ${frames} frames: ${far.map((px) => px.toFixed(1)).join(", ")} px`,
      );
    },
  ],
];
