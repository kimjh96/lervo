// The layout check's conversation header (ADE craft rules, 12): a sub-conversation's title, which
// the person renames in place, reaches out by its fill's padding, so the fill must stop at the
// parent's chevron rather than lie over it, and a press inside the open field must keep the field's
// fill. Bora found both on #1572: the press rule of the name also matched the field, which wears
// the name's class, and painted its pressed step over the field. A field that Return or Escape ends
// gives the focus back to the name, so the keyboard keeps its place (ADE patterns, "Focus").
//
// A title that changes its length lays out nothing but itself. WebKit drew the whole window again
// for it, eight tiles of 4 MB, while the header was laid out with the main area, and more than one
// tile while a box after the title took up the free room (pli_00f8dd24). No script can count the
// tiles of a headless WebKit, so this holds the two causes instead.
/* global document, getComputedStyle, NodeFilter -- handed to the page */
import assert from "node:assert/strict";

/** Longer than the parent's entrance. */
const SETTLED_MS = 600;

/** The title the person renames, and the chevron after the parent. */
const TITLE = 'h1 button[title="Rename"]';
const CHEVRON = "h1 svg";
const FIELD = "h1 input";
/** What the header's own layout must hold, so that nothing inside it lays out the main area. */
const HELD = ["size", "layout"];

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

/** The checks; each opens the layout page itself. */
export const titleChecks = {
  "a title that grows lays out nothing but itself": async (page) => {
    // The whole header of a conversation, with the controls after its title.
    await page.evaluate(() => globalThis.__layout.removal("workspace_has_changes"));
    await page.waitForTimeout(SETTLED_MS);
    const { contain, grew, others, moved } = await page.evaluate(() => {
      const title = document.querySelector("header h1");
      const header = title.closest("header");
      const rest = [...header.children].filter((child) => child !== title);
      const boxOf = (element) => JSON.stringify(element.getBoundingClientRect());
      const before = rest.map(boxOf);
      const width = title.getBoundingClientRect().width;
      const words = document.createTreeWalker(title, NodeFilter.SHOW_TEXT).nextNode();
      words.data += words.data;
      return {
        contain: getComputedStyle(header).contain,
        grew: title.getBoundingClientRect().width > width,
        others: rest.length,
        moved: rest.filter((child, at) => boxOf(child) !== before[at]).length,
      };
    });
    assert.ok(grew && others > 0, `the title grew: ${grew}, parts after it: ${others}`);
    for (const kind of HELD)
      assert.ok(
        contain === "strict" || contain.split(" ").includes(kind),
        `the header does not contain its ${kind} ("${contain}")`,
      );
    assert.equal(moved, 0, `${moved} of ${others} parts after the title changed their box`);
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
