// The layout check's lines of a question (ADE design system, "States"):
// - Held down, a line keeps the fill it shows under the pointer: the "Other" line on its mark, its
//   padding, and in its field, where a drag that selects words keeps the line's fill too. Until
//   pli_f72d03f2 a press stepped the fill, which the color transition faded in, so a press read as
//   a flicker (Mira); before #1582's fix that step also reached the line through the field.
// - A chosen line keeps its selected fill under the pointer and while held, and a chosen "Other"
//   line keeps it while its field holds the focus. The hover and focus rules outranked the selected
//   one, so a chosen line paled to the hover fill (Bora, #1582).
/* global document, getComputedStyle -- handed to the page */
import assert from "node:assert/strict";

/** The first option, which the chosen scene chooses, and the second, which stays unchosen. */
const FIRST = "[role=radiogroup] > button[data-option]:nth-child(1)";
const SECOND = "[role=radiogroup] > button[data-option]:nth-child(2)";
/** The "Other" line, its mark, and its field. */
const OTHER = "[role=radiogroup] > div";
const OTHER_MARK = `${OTHER} > [data-option]`;
const FIELD = `${OTHER} > input`;

/** Longer than the line's color transition, in case a transition is still running. */
const SETTLED_MS = 400;

/** The fill of the line `line` once its color has settled. */
const fill = async (page, line = OTHER) => {
  await page.waitForTimeout(SETTLED_MS);
  return page.evaluate(
    (selector) => getComputedStyle(document.querySelector(selector)).backgroundColor,
    line,
  );
};

/** The box of the element `selector`. */
const box = (page, selector) =>
  page.evaluate((target) => {
    const { x, y, width, height } = document.querySelector(target).getBoundingClientRect();
    return { x, y, width, height };
  }, selector);

const middle = (area) => [area.x + area.width / 2, area.y + area.height / 2];

/** Leaves the lines at rest: the pointer away and nothing focused. */
async function rest(page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.activeElement?.blur());
}

/** The fill of `line` under the pointer at `point`, then held down there, then let go. */
async function press(page, point, { drag, line = OTHER } = {}) {
  await rest(page);
  await page.mouse.move(...point);
  const hovered = await fill(page, line);
  await page.mouse.down();
  if (drag !== undefined) await page.mouse.move(...drag, { steps: 4 });
  const held = await fill(page, line);
  await page.mouse.up();
  const released = await fill(page, line);
  return { hovered, held, released };
}

/** Lays out the question with `chosen` chosen and no transition, so a fill is read where it lands. */
async function show(page, scheme, chosen) {
  await page.emulateMedia({ colorScheme: scheme });
  await page.evaluate((line) => globalThis.__layout.options(line), chosen);
  await page.addStyleTag({ content: "* { transition: none !important; }" });
}

async function otherHeld(page) {
  const line = await box(page, OTHER);
  const mark = await box(page, OTHER_MARK);
  const field = await box(page, FIELD);
  await rest(page);
  const atRest = await fill(page);

  const onMark = await press(page, middle(mark));
  assert.notEqual(onMark.hovered, atRest, "the line shows no hover under the pointer");
  assert.equal(onMark.held, onMark.hovered, "held on the mark, the line leaves its hover");

  const onPadding = await press(page, [line.x + 2, line.y + line.height / 2]);
  assert.equal(onPadding.held, onPadding.hovered, "held on the padding, the line leaves its hover");
  assert.equal(onPadding.held, onMark.held, "the padding's held fill differs from the mark's");

  const [fieldX, fieldY] = [field.x + 4, field.y + field.height / 2];
  const inField = await press(page, [fieldX, fieldY], {
    drag: [field.x + field.width - 4, fieldY],
  });
  assert.equal(inField.held, onMark.held, "a drag in the field leaves the line's hover");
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
}

async function chosenOption(page) {
  await rest(page);
  const chosen = await fill(page, FIRST);
  const unchosen = await press(page, middle(await box(page, SECOND)), { line: SECOND });
  assert.notEqual(
    chosen,
    unchosen.hovered,
    "the selected fill is the hover fill, so it tests nothing",
  );
  assert.equal(unchosen.held, unchosen.hovered, "held, an option leaves its hover");
  const onChosen = await press(page, middle(await box(page, FIRST)), { line: FIRST });
  assert.equal(
    onChosen.hovered,
    chosen,
    "a chosen option pales to the hover fill under the pointer",
  );
  assert.equal(onChosen.held, chosen, "held, a chosen option leaves its selected fill");
}

/** Lays the question out again with `chosen` chosen, keeping the scheme and the transitions off. */
const choose = (page, chosen) => page.evaluate((line) => globalThis.__layout.options(line), chosen);

async function chosenOther(page) {
  const padding = async () => {
    const line = await box(page, OTHER);
    return press(page, [line.x + 2, line.y + line.height / 2]);
  };
  await choose(page, undefined);
  const unchosen = await padding();
  await choose(page, "other");
  await rest(page);
  const chosen = await fill(page);
  assert.notEqual(
    chosen,
    unchosen.hovered,
    "the selected fill is the hover fill, so it tests nothing",
  );
  const onPadding = await padding();
  assert.equal(
    onPadding.hovered,
    chosen,
    "a chosen Other line pales to the hover fill under the pointer",
  );
  assert.equal(onPadding.held, chosen, "held, a chosen Other line leaves its selected fill");
  await rest(page);
  await page.focus(FIELD);
  assert.equal(
    await fill(page),
    chosen,
    "a chosen Other line pales while its field holds the focus",
  );
}

const SCENES = [
  [
    `the "Other" line keeps its hover held on its mark, its padding, and in its field`,
    undefined,
    otherHeld,
  ],
  [
    "a chosen option keeps its selected fill under the pointer and while held",
    "option",
    chosenOption,
  ],
  [
    `a chosen "Other" line keeps its selected fill under the pointer, while held, and while its field is focused`,
    "other",
    chosenOther,
  ],
];

/** The checks; each opens the layout page itself. */
export const optionChecks = Object.fromEntries(
  ["light", "dark"].flatMap((scheme) =>
    SCENES.map(([name, chosen, check]) => [
      `${name}, in ${scheme}`,
      async (page) => {
        await show(page, scheme, chosen);
        await check(page);
      },
    ]),
  ),
);
