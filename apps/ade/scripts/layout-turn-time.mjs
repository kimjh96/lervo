// The layout check's finished turn (Lervo ADE sessions, "The turn summary"): the conversation tells
// how long a turn took from its own items, so the time shows under the turn's last reply whether
// or not the core summarizes turns, and a summary the core could not read says so after the time.
// Both read the real `Conversation`, so a conversation that leaves out the turn's line when the
// core keeps no summaries fails the first, and a line that puts the failure first fails the second.
// The last two bring the turn's end after the line's place is shown: a line that comes live fades
// in, and one a page after the window brings shows at once (ADE motion, principle 8), so a place
// that starts again with each live item at the end fails the first, and one that keeps its place
// across a later page fails the second.
/* global document, Element, MutationObserver -- handed to the page */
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

/**
 * Brings the turn's end `how` names and reports whether the line's layer ever fades in: an
 * observer set before the end arrives sees the layer as it mounts, before its fade ends and the
 * layer turns still.
 */
const lineFades = async (page, how) => {
  await page.evaluate((ending) => globalThis.__layout.turnEnding(ending), how);
  await page.evaluate((took) => {
    globalThis.__lineFaded = false;
    const seen = (element) =>
      element instanceof Element &&
      [element, ...element.querySelectorAll("[data-layer]")].some(
        (layer) =>
          layer.matches("[data-layer][data-enter]") && (layer.textContent ?? "").includes(took),
      );
    const observer = new MutationObserver((changes) => {
      for (const change of changes) {
        const nodes = change.type === "attributes" ? [change.target] : [...change.addedNodes];
        if (nodes.some(seen)) globalThis.__lineFaded = true;
      }
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-enter"],
    });
    globalThis.__lineObserver = observer;
  }, TOOK);
  assert.ok(!(await replyRowNow(page)).includes(TOOK), "the line showed before the turn ended");
  await page.evaluate(() => globalThis.__layout.turnEnd());
  await replyRow(page, TOOK);
  return page.evaluate(() => {
    globalThis.__lineObserver.disconnect();
    return globalThis.__lineFaded;
  });
};

/** The text of the conversation's row that holds the reply, as it is now. */
const replyRowNow = (page) =>
  page.evaluate(
    () =>
      [...document.querySelectorAll("[data-index]")]
        .map((element) => element.textContent ?? "")
        .find((content) => content.includes("The limit is fixed.")) ?? "",
  );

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
  "a turn that ends live fades its line in": async (page) => {
    assert.ok(await lineFades(page, "live"), "the line of a turn that ended live showed at once");
  },
  "a turn whose end a later page brings shows its line at once": async (page) => {
    assert.ok(!(await lineFades(page, "later page")), "the line a later page brought faded in");
  },
};
