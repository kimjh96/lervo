// The layout check's sidebar footer notice (ADE design system, "States"): the line shows the hover
// of the button that opens its details and keeps it while that button is held, and the pointer on
// its action, a button of its own, leaves the line as it is. Until 2026-12-07 holding Restart down
// darkened the whole line; until pli_f72d03f2 holding the line stepped its fill again, which the
// color transition faded in, so a press read as a flicker (Mira).
/* global document, getComputedStyle -- handed to the page */
import assert from "node:assert/strict";

const LINE = "[data-pressable]";
const OPENS = `${LINE} button[aria-expanded]`;
const ACTION = `${LINE} button:not([aria-expanded])`;
/** Longer than the line's color transition. */
const SETTLED_MS = 400;

/** The line's fill once its color has settled. */
const fill = async (page) => {
  await page.waitForTimeout(SETTLED_MS);
  return page.evaluate(
    (selector) => getComputedStyle(document.querySelector(selector)).backgroundColor,
    LINE,
  );
};

/** The line's fill at rest, under the pointer, and held down, with the pointer on `button`. */
async function states(page, button) {
  await page.mouse.move(0, 0);
  const rest = await fill(page);
  await page.hover(button);
  const hovered = await fill(page);
  await page.mouse.down();
  const held = await fill(page);
  await page.mouse.up();
  return { rest, hovered, held };
}

/** The checks; each opens the layout page itself. */
export const footerNoticeChecks = {
  "the footer notice line keeps its hover while held, and never shows its action's": async (
    page,
  ) => {
    await page.evaluate(() => globalThis.__layout.notice());
    const opens = await states(page, OPENS);
    assert.notEqual(opens.hovered, opens.rest, "the line shows no hover under the pointer");
    assert.equal(opens.held, opens.hovered, `held, the line leaves its hover for ${opens.held}`);
    const action = await states(page, ACTION);
    assert.equal(action.hovered, action.rest, `on Restart the line fills ${action.hovered}`);
    assert.equal(action.held, action.rest, `holding Restart fills the line ${action.held}`);
  },
};
