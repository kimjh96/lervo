// The layout check's unsure messages (ADE design patterns, "Notifications and notices"): a message
// nobody can tell the agent got folds past two lines with a caret to open it, keeps that caret while
// it is open, and folds again; a message left open, or one that fits, shows none.
/* global document -- handed to the page */
import assert from "node:assert/strict";

/** A message the person wrote, long enough to run past two folded lines at 320 px. */
const LONG = "Move the release notes into the changelog and keep every heading. ".repeat(4);

/** The unsure message's caret, whether it is open, and the height its text takes. */
const unsureState = (page) =>
  page.evaluate(() => {
    const caret = document.querySelector("button[aria-expanded]");
    const text = document.querySelector("p[data-folded], p:last-of-type");
    return {
      caret: caret?.getAttribute("aria-expanded") ?? null,
      height: text === null ? 0 : text.getBoundingClientRect().height,
    };
  });

/** The checks; each opens the layout page itself. */
export const unsureChecks = {
  "an unsure message the person opens keeps its caret and folds again": async (page) => {
    await page.evaluate((text) => globalThis.__layout.unsure(text, false), LONG);
    await page.waitForTimeout(100);
    const closed = await unsureState(page);
    assert.equal(closed.caret, "false", "a long message folds without a caret to open it");
    await page.click("button[aria-expanded]");
    await page.waitForTimeout(300);
    const opened = await unsureState(page);
    assert.equal(opened.caret, "true", "an opened message lost its caret");
    assert.ok(opened.height > closed.height, `opened, the text is ${opened.height} px high`);
    await page.click("button[aria-expanded]");
    await page.waitForTimeout(300);
    const folded = await unsureState(page);
    assert.equal(folded.caret, "false", "the message does not fold again");
    assert.ok(
      Math.abs(folded.height - closed.height) < 1,
      `folded again, it is ${folded.height} px`,
    );
    await page.evaluate((text) => globalThis.__layout.unsure(text, true), LONG);
    await page.waitForTimeout(100);
    assert.equal((await unsureState(page)).caret, "true", "a message left open shows no caret");
    await page.evaluate(() => globalThis.__layout.unsure("Fix the build.", false));
    await page.waitForTimeout(100);
    assert.equal((await unsureState(page)).caret, null, "a message that fits has a caret");
  },
};
