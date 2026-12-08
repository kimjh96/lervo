// The layout check's "Other" line of a question (ADE design system, "States"): a press on the line's
// mark or its padding steps the line's fill, as an option's press does, and a press or a drag that
// selects words in its field does not. Until #1582's fix `:active` reached the line through the
// field, so the line held its pressed fill while the person selected their own words.
/* global document, getComputedStyle -- handed to the page */
import assert from "node:assert/strict";

/** The "Other" field; its line is its parent. */
const FIELD = "[role=radiogroup] input";

/** Longer than the line's color transition, in case a transition is still running. */
const SETTLED_MS = 400;

/** The line's fill once its color has settled. */
const fill = async (page) => {
  await page.waitForTimeout(SETTLED_MS);
  return page.evaluate(
    (field) => getComputedStyle(document.querySelector(field).parentElement).backgroundColor,
    FIELD,
  );
};

/** The boxes of the line, its mark, and its field. */
const boxes = (page) =>
  page.evaluate((field) => {
    const box = (element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    const input = document.querySelector(field);
    const line = input.parentElement;
    return { line: box(line), mark: box(line.querySelector("[data-option]")), field: box(input) };
  }, FIELD);

const middle = (box) => [box.x + box.width / 2, box.y + box.height / 2];

/** Leaves the line at rest: the pointer away and nothing focused. */
async function rest(page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.activeElement?.blur());
}

/** The line's fill under the pointer at `point`, then held down there, then let go. */
async function press(page, point, drag) {
  await rest(page);
  await page.mouse.move(...point);
  const hovered = await fill(page);
  await page.mouse.down();
  if (drag !== undefined) await page.mouse.move(...drag, { steps: 4 });
  const held = await fill(page);
  await page.mouse.up();
  const released = await fill(page);
  return { hovered, held, released };
}

/** The checks; each opens the layout page itself. */
export const optionChecks = Object.fromEntries(
  ["light", "dark"].map((scheme) => [
    `the "Other" line shows a press on its mark and padding, never in its field, in ${scheme}`,
    async (page) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.evaluate(() => globalThis.__layout.options());
      // No transition, so a fill is read where it lands, never on its way.
      await page.addStyleTag({ content: "* { transition: none !important; }" });
      const { line, mark, field } = await boxes(page);
      await rest(page);
      const atRest = await fill(page);

      const onMark = await press(page, middle(mark));
      assert.notEqual(onMark.hovered, atRest, "the line shows no hover under the pointer");
      assert.notEqual(onMark.held, onMark.hovered, "a press on the mark shows no press");

      const onPadding = await press(page, [line.x + 2, line.y + line.height / 2]);
      assert.notEqual(onPadding.held, onPadding.hovered, "a press on the padding shows no press");
      assert.equal(onPadding.held, onMark.held, "the padding's press differs from the mark's");

      const [fieldX, fieldY] = [field.x + 4, field.y + field.height / 2];
      const inField = await press(page, [fieldX, fieldY], [field.x + field.width - 4, fieldY]);
      assert.notEqual(inField.held, onMark.held, "a drag in the field shows the line's press");
      assert.equal(
        inField.held,
        inField.released,
        "a drag in the field leaves the line other than its focused fill",
      );
      const selected = await page.evaluate((selector) => {
        const input = document.querySelector(selector);
        return input.selectionEnd - input.selectionStart;
      }, FIELD);
      assert.ok(selected > 0, "the drag selected no words, so it tested nothing");
    },
  ]),
);
