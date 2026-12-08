// The layout check's sidebar footer notice (ADE design system, "States"): the line shows the hover
// and the press of the button that opens its details, and the pointer on its action, a button of
// its own, leaves the line as it is. Until 2026-12-07 holding Restart down darkened the whole line.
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
  "the footer notice line shows its own press, never its action's": async (page) => {
    await page.evaluate(() => globalThis.__layout.notice());
    const opens = await states(page, OPENS);
    assert.notEqual(opens.hovered, opens.rest, "the line shows no hover under the pointer");
    assert.notEqual(opens.held, opens.hovered, "the line shows no press");
    const action = await states(page, ACTION);
    assert.equal(action.hovered, action.rest, `on Restart the line fills ${action.hovered}`);
    assert.equal(action.held, action.rest, `holding Restart fills the line ${action.held}`);
  },
};
