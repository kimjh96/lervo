// Whether a row is as tall as the conversation counted it before drawing it (`check-main-area.mjs`
// runs this). The estimate keeps its own copy of what the style sheets draw, so a change of either
// alone would show here. A reply with 24 lines of code was once counted 195 px too tall, and the
// correction, held while the wheel turned, took a reader 38 px back (pli_9713a311).
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { settle } from "./page-settle.mjs";

/** The most an estimate may miss: one line drawn 1 px off, in a block of 24, is far past it. */
const MISS_PX = 1;
/** Windows that hold every row at once, so each one is drawn: the list at its full width, and not. */
const WINDOWS = [
  { width: 1200, height: 4800 },
  { width: 700, height: 4800 },
];

/** A conversation of more than two pages, so an earlier page lands with another before it. */
const MESSAGES = 400;

export const estimateChecks = (theme) => [
  ...WINDOWS.map((size) => [
    `every shape of row is drawn as tall as it was estimated, ${size.width} px wide, in ${theme}`,
    async (page) => {
      await page.setViewportSize(size);
      const names = await page.evaluate((mode) => globalThis.__mainArea.showShapes(mode), theme);
      await settle(page);
      const { estimated, drawn } = await page.evaluate(() => ({
        estimated: globalThis.__mainArea.estimates(),
        drawn: [...document.querySelectorAll('main [role="log"] [data-index]')].map((row) => [
          Number(row.dataset.index),
          row.getBoundingClientRect().height,
        ]),
      }));
      const heights = new Map(drawn);
      assert.equal(heights.size, names.length, `${theme}: not every row was drawn`);
      const missed = names
        .map((name, at) => ({ name, px: estimated[at] - heights.get(at) }))
        .filter(({ px }) => Math.abs(px) > MISS_PX)
        .map(({ name, px }) => `${name} by ${px.toFixed(1)} px`);
      assert.deepEqual(missed, [], `${theme}: the estimate missed ${missed.join(", ")}`);
    },
  ]),
  [
    `reading an earlier page up to its top leaves the list as long as it was, in ${theme}`,
    async (page) => {
      await page.evaluate((mode) => globalThis.__mainArea.open(mode), theme);
      // The first page's rows are measured as it opens; the page that lands above them is not.
      for (const pages of [1, 2]) {
        await page.evaluate(
          ([count, held]) => globalThis.__mainArea.deliverPage(count, held),
          [MESSAGES, pages],
        );
        await settle(page);
      }
      const { before, after } = await page.evaluate(async () => {
        const log = document.querySelector('main [role="log"]');
        const before = log.scrollHeight;
        while (log.scrollTop > 0) {
          log.scrollTop -= log.clientHeight / 2;
          await new Promise((painted) => requestAnimationFrame(() => setTimeout(painted)));
        }
        return { before, after: log.scrollHeight };
      });
      assert.ok(before > 0, `${theme}: the page did not show`);
      assert.ok(
        Math.abs(after - before) <= MISS_PX,
        `${theme}: the list grew by ${after - before} px as its rows were drawn`,
      );
    },
  ],
];
