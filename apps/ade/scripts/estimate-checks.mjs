// Whether a row is as tall as the conversation counted it before drawing it (`check-main-area.mjs`
// runs this). The estimate keeps its own copy of what the style sheets draw, so a change of either
// alone would show here. A reply with 24 lines of code was once counted 195 px too tall, and the
// correction, held while the wheel turned, took a reader 38 px back (pli_9713a311).
/* global document -- handed to the page */
import assert from "node:assert/strict";

import { settle } from "./page-settle.mjs";

/** The most an estimate may miss: one line drawn 1 px off, in a block of 24, is far past it. */
const MISS_PX = 1;
/** A window that holds every row at once, so each one is drawn. */
const TALL = { width: 1200, height: 2400 };

export const estimateChecks = (theme) => [
  [
    `every shape of row is drawn as tall as it was estimated, in ${theme}`,
    async (page) => {
      await page.setViewportSize(TALL);
      const rows = await page.evaluate((mode) => globalThis.__mainArea.showShapes(mode), theme);
      await settle(page);
      const drawn = await page.evaluate(() =>
        [...document.querySelectorAll('main [role="log"] [data-index]')].map((row) => [
          Number(row.dataset.index),
          row.getBoundingClientRect().height,
        ]),
      );
      const heights = new Map(drawn);
      assert.equal(heights.size, rows.length, `${theme}: not every row was drawn`);
      const missed = rows
        .map(({ name, estimatedPx }, at) => ({ name, px: estimatedPx - heights.get(at) }))
        .filter(({ px }) => Math.abs(px) > MISS_PX)
        .map(({ name, px }) => `${name} by ${px.toFixed(1)} px`);
      assert.deepEqual(missed, [], `${theme}: the estimate missed ${missed.join(", ")}`);
    },
  ],
];
