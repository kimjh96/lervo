// The growing text's checks in the main area harness (ADE convention, "Performance"): text that
// streams into a reply shows in that reply's row, the lead's and a joined agent's alike, while the
// conversation's rows stay the same values. Rows that became new for each piece of text made the
// view order and measure every row of a room again for each frame of it (pli_06976a54).
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { settle } from "./page-settle.mjs";

const LOG = '[role="log"]';
/** Where the lead's growing reply and the joined agent's stand in time, after every other item. */
const LEAD_AT = 10_000;
const JOINED_AT = 20_000;
/** The page's call that grows each reply, and what it is given before the text. */
const GROWS = { "the lead's": ["grow", LEAD_AT], "a joined agent's": ["growJoined"] };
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

/** Whether the conversation comes to show `text` while the reply that says it still grows. */
const shows = (page, text) =>
  page
    .waitForFunction(
      ([log, wanted]) => document.querySelector(log).textContent.includes(wanted),
      [LOG, text],
      { timeout: SHOWN_WITHIN_MS },
    )
    .then(
      () => true,
      () => false,
    );

/** Each check by its name; `open` shows the conversation at rest at its end. */
export const grownTextChecks = (theme, open) =>
  Object.entries(GROWS).map(([whose, call]) => [
    `text that grows ${whose} reply shows in its row and leaves the rows as they are, in ${theme}`,
    async (page) => {
      await open(page);
      await page.evaluate(
        ([lead, joined]) => {
          globalThis.__mainArea.arrive("growing", lead);
          globalThis.__mainArea.join("Joined. ", joined);
        },
        [LEAD_AT, JOINED_AT],
      );
      await settle(page);
      const before = await page.evaluate(() => globalThis.__mainArea.rowsTaken());
      assert.ok(before.lead > 0 && before.members > 0, `${theme}: the page read no rows`);
      await stream(page, call, PIECES);
      const text = PIECES.join("").trim();
      assert.ok(await shows(page, text), `${theme}: ${whose} row never showed the text it grew`);
      const after = await page.evaluate(() => globalThis.__mainArea.rowsTaken());
      assert.deepEqual(after, before, `${theme}: the rows became new as ${whose} text grew`);
    },
  ]);
