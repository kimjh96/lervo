// The growing text's checks in the main area harness (ADE convention, "Performance"): text that
// streams into a reply shows in that reply's row and in no other, the lead's and a joined agent's
// alike, while the conversation's rows stay the same values and the workspace around them does not
// draw again. Rows that became new for each piece of text made the view order and measure every row
// of a room again for each frame of it (pli_06976a54).
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { settle } from "./page-settle.mjs";

const LOG = '[role="log"]';
const ROWS = `${LOG} [data-index]`;
/** Where the lead's growing reply and the joined agent's stand in time, after every other item. */
const LEAD_AT = 10_000;
const JOINED_AT = 20_000;
/** The words each reply opens with, before it grows. */
const LEAD_OPENS = `Message ${LEAD_AT} `;
const JOINED_OPENS = "Joined. ";
/** The page's call that grows each reply, what it is given before the text, and the reply's words. */
const GROWS = {
  "the lead's": { call: ["grow", LEAD_AT], opens: LEAD_OPENS },
  "a joined agent's": { call: ["growJoined"], opens: JOINED_OPENS },
};
/** The pieces of text a reply receives, one a frame. */
const PIECES = Array.from({ length: 12 }, (_, index) => `piece${index} `);
/** How long the last piece may take to show, in ms: past the pace a reply shows its text at. */
const SHOWN_WITHIN_MS = 5000;

/** Brings `pieces` to one reply, one a frame, through the page's `call`. */
const stream = (page, [call, ...first], pieces) =>
  page.evaluate(
    async ([name, given, texts]) => {
      for (const text of texts) {
        globalThis.__mainArea[name](...given, text);
        await new Promise((next) => requestAnimationFrame(next));
      }
    },
    [call, first, pieces],
  );

/** The places of the rows that say `text`, one for each time they say it. */
const rowsSaying = (page, text) =>
  page.evaluate(
    ([rows, wanted]) =>
      [...document.querySelectorAll(rows)].flatMap((row) =>
        Array.from({ length: row.textContent.split(wanted).length - 1 }, () => row.dataset.index),
      ),
    [ROWS, text],
  );

/** Whether the row at `place` comes to show `text` while the reply that says it still grows. */
const shows = (page, place, text) =>
  page
    .waitForFunction(
      ([row, wanted]) => document.querySelector(row)?.textContent.includes(wanted) === true,
      [`${LOG} [data-index="${place}"]`, text],
      { timeout: SHOWN_WITHIN_MS },
    )
    .then(
      () => true,
      () => false,
    );

/** Each check by its name; `open` shows the conversation at rest at its end. */
export const grownTextChecks = (theme, open) =>
  Object.entries(GROWS).map(([whose, { call, opens }]) => [
    `text that grows ${whose} reply shows in its row alone and leaves the rows as they are, in ${theme}`,
    async (page) => {
      await open(page);
      await page.evaluate(
        ([lead, joined, words]) => {
          globalThis.__mainArea.arrive("growing", lead);
          globalThis.__mainArea.joinReplying(words, joined);
        },
        [LEAD_AT, JOINED_AT, JOINED_OPENS],
      );
      await settle(page);
      const before = await page.evaluate(() => globalThis.__mainArea.rowsTaken());
      assert.ok(before.lead > 0 && before.members > 0, `${theme}: the page read no rows`);
      const own = [...new Set(await rowsSaying(page, opens))];
      assert.equal(own.length, 1, `${theme}: ${whose} reply is not in one row`);
      await stream(page, call, PIECES);
      const text = PIECES.join("").trim();
      assert.ok(
        await shows(page, own[0], text),
        `${theme}: ${whose} row never showed the text it grew`,
      );
      const saying = await rowsSaying(page, PIECES[0]);
      assert.deepEqual(saying, own, `${theme}: ${whose} text shows outside its own row, or twice`);
      const after = await page.evaluate(() => globalThis.__mainArea.rowsTaken());
      assert.deepEqual(after, before, `${theme}: rows or workspace were new as ${whose} text grew`);
    },
  ]);
