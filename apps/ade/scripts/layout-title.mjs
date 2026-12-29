// The layout check's conversation header (ADE craft rules, 12): a sub-conversation's title, which
// the person renames in place, reaches out by its fill's padding, so the fill must stop at the
// parent's chevron rather than lie over it, and a press inside the open field must keep the field's
// fill. Bora found both on #1572: the press rule of the name also matched the field, which wears
// the name's class, and painted its pressed step over the field. A field that Return or Escape ends
// gives the focus back to the name, so the keyboard keeps its place (ADE patterns, "Focus").
//
// The two titles share the line: each shortens to an ellipsis only once both do not fit, and neither
// lies over the other. The parent's place shrank under words that could not, which then ran up to
// 149 px over the title at the smallest window (pli_dbaef9a7).
//
// A title that changes its length lays out nothing but itself. WebKit drew the whole window again
// for it, eight tiles of 4 MB, while the header was laid out with the main area, and more than one
// tile while a box after the title took up the free room (pli_00f8dd24). No script can count the
// tiles of a headless WebKit, so this holds the two causes instead.
/* global document, getComputedStyle, NodeFilter -- handed to the page */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/** Longer than the parent's entrance. */
const SETTLED_MS = 600;

/** Longer than a parent just shown dwells before it leaves, and its leaving. */
const CLOSED_MS = 1500;

/** The title the person renames, and the chevron after the parent. */
const TITLE = 'h1 button[title="Rename"]';
const CHEVRON = "h1 svg";
const FIELD = "h1 input";
/** The words of the parent's title. */
const PARENT = "h1 button:not([title='Rename'])";
/** What the header's own layout must hold, so that nothing inside it lays out the main area. */
const HELD = ["size", "layout"];

/** The smallest window the app opens, whose header has the least room. */
const SMALLEST = JSON.parse(
  readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"),
).app.windows[0];
/** Titles no window shows whole, and ones every window does. */
const LONG = {
  parent: "Release train for the desktop app and every place that names it ".repeat(4).trim(),
  own: "Rename the settings page so that all of its places read the same words ".repeat(4).trim(),
};
const SHORT = { parent: "Release train", own: "Fix the arrival count" };
/** How far the room of two long titles may differ: the gap before the title and its fill's reach. */
const SHARE_PX = 16;
/** How each pair of titles may show. */
const PAIRS = [
  { name: "both long", titles: LONG, whole: { parent: false, own: false } },
  {
    name: "a long title",
    titles: { ...SHORT, own: LONG.own },
    whole: { parent: true, own: false },
  },
  {
    name: "a long parent",
    titles: { ...SHORT, parent: LONG.parent },
    whole: { parent: false, own: true },
  },
  { name: "both short", titles: SHORT, whole: { parent: true, own: true } },
];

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
  await page.evaluate((value) => globalThis.__layout.title({ renames: value }), renames);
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
  "a parent's title and a sub-conversation's title never lie over each other": async (page) => {
    await page.setViewportSize({ width: SMALLEST.minWidth, height: SMALLEST.minHeight });
    for (const renames of [true, false])
      for (const { name, titles, whole } of PAIRS) {
        const shown = `${name}${renames ? "" : ", as text"}`;
        await page.evaluate((given) => globalThis.__layout.title(given), { ...titles, renames });
        await page.waitForTimeout(SETTLED_MS);
        const read = await page.evaluate(
          ([parentOf, chevronOf]) => {
            const heading = document.querySelector("h1");
            const parent = document.querySelector(parentOf);
            const own = heading.firstElementChild.lastElementChild;
            const boxOf = (element) => element.getBoundingClientRect().toJSON();
            const partOf = (element) => ({
              ...boxOf(element),
              cut: element.scrollWidth > element.clientWidth,
              ends: getComputedStyle(element).textOverflow,
              tooltip: element.title,
            });
            return {
              heading: boxOf(heading),
              chevron: boxOf(document.querySelector(chevronOf)),
              parent: partOf(parent),
              own: partOf(own),
            };
          },
          [PARENT, CHEVRON],
        );
        const { heading, parent, chevron, own } = read;
        assert.ok(
          parent.right <= chevron.left && chevron.right <= own.left && own.right <= heading.right,
          `${shown}: the parent ends at ${parent.right}, the chevron stands at ${chevron.left} to ` +
            `${chevron.right}, the title at ${own.left} to ${own.right} of ${heading.right}`,
        );
        assert.deepEqual(
          { parent: !parent.cut, own: !own.cut },
          whole,
          `${shown}: which titles show whole`,
        );
        for (const [which, part] of Object.entries({ parent, own }))
          if (part.cut) assert.equal(part.ends, "ellipsis", `${shown}: how the ${which} ends`);
        assert.equal(parent.tooltip, titles.parent, `${shown}: the parent's whole title`);
        // Two long titles have the same room, whatever their lengths.
        if (name === "both long")
          assert.ok(
            Math.abs(chevron.right - heading.left - (own.right - chevron.right)) <= SHARE_PX,
            `${shown}: the parent has ${chevron.right - heading.left} px, the title ` +
              `${own.right - chevron.right} px`,
          );
      }
  },
  "a parent's words stand still while its place opens and closes": async (page) => {
    await page.setViewportSize({ width: SMALLEST.minWidth, height: SMALLEST.minHeight });
    for (const { name, titles } of PAIRS) {
      await page.evaluate((given) => globalThis.__layout.title(given), titles);
      await page.waitForTimeout(SETTLED_MS);
      // A parent that closes, then the same parent listed again, as when the person moves between
      // a conversation without one and this one.
      for (const change of [{ ...titles, parent: null }, titles]) {
        const read = await page.evaluate(
          async ([given, parentOf, ms]) => {
            const heading = document.querySelector("h1");
            const own = heading.firstElementChild.lastElementChild;
            const widthOf = () => document.querySelector(parentOf)?.getBoundingClientRect().width;
            const rest = widthOf();
            const start = own.getBoundingClientRect().left;
            globalThis.__layout.titles(given);
            const widths = [];
            for (const from = performance.now(); performance.now() - from < ms;) {
              await new Promise(globalThis.requestAnimationFrame);
              widths.push(widthOf());
            }
            const seen = widths.filter((width) => width !== undefined);
            return {
              moved: own.getBoundingClientRect().left !== start,
              frames: seen.length,
              whole: rest ?? seen.at(-1),
              narrowest: Math.min(...seen),
              widest: Math.max(...seen),
            };
          },
          [change, PARENT, CLOSED_MS],
        );
        const step = `${name}, ${change.parent === null ? "closing" : "opening"}`;
        assert.ok(read.moved && read.frames > 1, `${step}: nothing moved, ${read.frames} frames`);
        assert.ok(
          read.widest - read.narrowest < 1 && Math.abs(read.whole - read.widest) < 1,
          `${step}: the parent's words were ${read.narrowest} to ${read.widest} px wide over ` +
            `${read.frames} frames, ${read.whole} px at rest`,
        );
      }
    }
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
