// The layout check's conversation header (ADE craft rules, 12): a sub-conversation's title, which
// the person renames in place, reaches out by its fill's padding, so the fill must stop at the
// parent's chevron rather than lie over it, and a press inside the open field must keep the field's
// fill. Bora found both on #1572: the press rule of the name also matched the field, which wears
// the name's class, and painted its pressed step over the field. A field that Return or Escape ends
// gives the focus back to the name, so the keyboard keeps its place (ADE patterns, "Focus").
/* global document, getComputedStyle, NodeFilter -- handed to the page */
import assert from "node:assert/strict";

/** Longer than the parent's entrance. */
const SETTLED_MS = 600;

/** The title the person renames, and the chevron after the parent. */
const TITLE = 'h1 button[title="Rename"]';
const CHEVRON = "h1 svg";
const FIELD = "h1 input";

/** Opens the title's field from the keyboard, ends it with `key`, and reads where the focus is. */
async function endFieldWith(page, key) {
  await page.evaluate(() => globalThis.__layout.title());
  await page.waitForTimeout(SETTLED_MS);
  await page.locator(TITLE).focus();
  await page.keyboard.press("Enter");
  const field = page.locator(FIELD);
  await field.waitFor();
  assert.equal(
    await field.evaluate((element) => element === document.activeElement),
    true,
    "Return on the name did not put the focus in the field",
  );
  await page.keyboard.press(key);
  await field.waitFor({ state: "detached" });
  return page.evaluate((title) => document.activeElement === document.querySelector(title), TITLE);
}

/** The colors of the conversation's own title, the last words in the header, and of the chevron. */
async function colorsWhenItRenames(page, renames) {
  await page.evaluate((value) => globalThis.__layout.title(value), renames);
  await page.waitForTimeout(SETTLED_MS);
  assert.equal(await page.locator(TITLE).count(), renames ? 1 : 0, "the title's button is wrong");
  return page.evaluate((mark) => {
    const heading = document.querySelector("h1");
    const words = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
    while (words.nextNode());
    return {
      title: words.currentNode.textContent,
      own: getComputedStyle(words.currentNode.parentElement).color,
      chevron: getComputedStyle(document.querySelector(mark)).color,
    };
  }, CHEVRON);
}

/** The checks; each opens the layout page itself. */
export const titleChecks = {
  "a conversation's own title keeps its color when the core does not rename": async (page) => {
    const renamed = await colorsWhenItRenames(page, true);
    const plain = await colorsWhenItRenames(page, false);
    assert.equal(plain.title, renamed.title, "the header's last words are not the own title");
    assert.equal(plain.own, renamed.own, "the own title took the parent's quiet color");
    assert.notEqual(plain.chevron, plain.own, "the parent's chevron is not quieter than the title");
  },
  "a sub-conversation's title fill stops at the parent's chevron": async (page) => {
    await page.evaluate(() => globalThis.__layout.title());
    await page.waitForTimeout(SETTLED_MS);
    const { fill, chevron } = await page.evaluate(
      ([title, mark]) => ({
        fill: document.querySelector(title).getBoundingClientRect().left,
        chevron: document.querySelector(mark).getBoundingClientRect().right,
      }),
      [TITLE, CHEVRON],
    );
    assert.ok(
      fill >= chevron,
      `the title's fill starts at ${fill}, over the chevron to ${chevron}`,
    );
  },
  "a press inside the open title field keeps the field's fill": async (page) => {
    await page.evaluate(() => globalThis.__layout.title());
    await page.waitForTimeout(SETTLED_MS);
    await page.click(TITLE);
    const field = page.locator(FIELD);
    await field.waitFor();
    const fillOf = () => field.evaluate((element) => getComputedStyle(element).backgroundColor);
    const resting = await fillOf();
    const box = await field.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    const pressed = await fillOf();
    await page.mouse.up();
    // The press is real: it reaches the field, which keeps the focus.
    assert.equal(
      await field.evaluate((element) => element === document.activeElement),
      true,
      "the press left the field",
    );
    assert.equal(pressed, resting, "a press inside the field painted over its fill");
  },
  "Return in the title field gives the focus back to the name": async (page) => {
    assert.equal(await endFieldWith(page, "Enter"), true, "Return left the name without the focus");
  },
  "Escape in the title field gives the focus back to the name": async (page) => {
    assert.equal(
      await endFieldWith(page, "Escape"),
      true,
      "Escape left the name without the focus",
    );
  },
};
