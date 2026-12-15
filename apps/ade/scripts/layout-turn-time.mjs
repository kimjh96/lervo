// The layout check's finished turn (Lervo ADE sessions, "The turn summary"): the conversation tells
// how long a turn took from its own items, so the time shows under the turn's last reply whether
// or not the core summarizes turns, and a summary the core could not read says so after the time.
// Both read the real `Conversation`, so a conversation that leaves out the turn's line when the
// core keeps no summaries fails the first, and a line that puts the failure first fails the second.
/* global document -- handed to the page */
import assert from "node:assert/strict";

const TOOK = "1m 15s";
const FAILED = "Lervo could not read this turn's summary (application_unavailable).";

/** The text of the conversation's row that holds the reply, once `shown` is in it. */
const replyRow = async (page, shown) => {
  // The page has none of this module's names, so the row is found inside what runs there.
  const row = (text) =>
    [...document.querySelectorAll("[data-index]")]
      .map((element) => element.textContent ?? "")
      .find((content) => content.includes(text));
  await page.waitForFunction(row, shown, { timeout: 5_000 });
  return page.evaluate(row, shown);
};

/** The checks; each opens the layout page itself. */
export const turnTimeChecks = {
  "a finished turn shows its time when the core keeps no summaries": async (page) => {
    await page.evaluate(() => globalThis.__layout.turnTime("keeps no summaries"));
    assert.ok((await replyRow(page, TOOK)).includes(TOOK));
  },
  "a summary the core could not read says so after the turn's time": async (page) => {
    await page.evaluate(() => globalThis.__layout.turnTime("fails"));
    const row = await replyRow(page, FAILED);
    assert.ok(row.includes(TOOK), `the line lost the turn's time: ${row}`);
    assert.ok(row.indexOf(TOOK) < row.indexOf(FAILED), `the failure came before the time: ${row}`);
  },
};
