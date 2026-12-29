// The working line's layout checks (Lervo ADE rooms, "The working line"): the status line shortens
// and lengthens with the window, its opened list stays open while an agent's activity changes and
// reads as one column, the row keeps one height, and the sentence ends in an ellipsis where even
// its shortest form does not fit. `check-layout.mjs` runs them with the other layout scenes.
// Fonts differ between machines, so no check names a width in pixels.

/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { listWidthChecks } from "./layout-list-width.mjs";

/** The page's window: every check starts at this size. */
export const HEIGHT = 900;
const NARROW = 220;
export const WIDE = 1600;
const ROW = '[data-working-line] [role="status"] + div';
/** The control over the line that opens everyone on it, there while the line says less. */
const PRESS = "[data-working-line] button[aria-controls]";
/** The opened list, named for a screen reader. */
const LIST = '[role="region"]';
/** The surface around it, which the window's body draws: the surface the press controls. */
const OPENED = `[id]:has(${LIST})`;
/** The longest the line takes to show what changed: the hold, the dwell, and both halves. */
const SETTLE_MS = 2000;

/** Waits until the page has laid out and painted what changed. */
const settle = (page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

const show = async (page, scene) => {
  await page.evaluate((shown) => globalThis.__layout.show(shown), scene);
  await settle(page);
};

const resize = async (page, width) => {
  await page.setViewportSize({ width, height: HEIGHT });
  await settle(page);
};

/**
 * The row's shown words, once the sentence has stood still for longer than a change takes to
 * start, without the forms laid out only to measure.
 */
const words = (page) =>
  page.evaluate(
    ([selector, quiet]) =>
      new Promise((done, fail) => {
        const read = () => {
          const row = document.querySelector(selector)?.cloneNode(true);
          if (row === undefined) return "";
          for (const hidden of row.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
          return row.textContent;
        };
        const started = performance.now();
        let last = read();
        let since = started;
        const look = () => {
          const now = performance.now();
          const text = read();
          const moving = document.querySelector(`${selector} [data-moving]`) !== null;
          if (text !== last || moving) {
            last = text;
            since = now;
          }
          if (now - since >= quiet) done(last);
          else if (now - started > quiet * 4)
            fail(new Error(`the line never stood still: ${last}`));
          else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
    [ROW, SETTLE_MS],
  );

const opened = (page) => page.locator(OPENED).count();

/** Waits for the list to finish opening or closing. */
const listBecomes = (page, open) =>
  page.waitForFunction(
    ([selector, wanted]) => document.querySelectorAll(selector).length > 0 === wanted,
    [OPENED, open],
    { timeout: 5000 },
  );

const lineChecks = {
  "the line shortens in a narrow window and lengthens again when the window widens": async (
    page,
  ) => {
    for (const background of [0, 3]) {
      await resize(page, WIDE);
      await show(page, { agents: 0 });
      await show(page, { agents: 8, waiting: 2, background });
      const full = await words(page);
      await resize(page, NARROW);
      const short = await words(page);
      assert.notEqual(short, full, `with ${background} out of a turn it shortens`);
      await resize(page, WIDE);
      assert.equal(await words(page), full, `with ${background} out of a turn it lengthens`);
    }
  },

  "an open list stays open, and the line pressable, while an activity changes": async (page) => {
    for (const agents of [2, 3, 4]) {
      await resize(page, NARROW);
      await show(page, { agents: 0 });
      await show(page, { agents });
      assert.equal(await page.locator(PRESS).count(), 1, `${agents} agents open a list`);
      await page.locator(PRESS).click();
      await listBecomes(page, true);
      const missing = await page.evaluate(
        ([press, scene]) =>
          new Promise((done) => {
            let left = 60;
            let frames = 0;
            const look = () => {
              if (document.querySelector(press) === null) frames += 1;
              if ((left -= 1) === 0) done(frames);
              else requestAnimationFrame(look);
            };
            globalThis.__layout.show(scene);
            look();
          }),
        [PRESS, { agents, changed: true }],
      );
      assert.equal(missing, 0, `${agents} agents: no frame loses the control`);
      assert.equal(
        await page.locator(PRESS).getAttribute("aria-expanded"),
        "true",
        `${agents} agents: the control stays expanded`,
      );
      assert.ok((await opened(page)) > 0, `${agents} agents: the list stays open`);
      // Closed again, so the next count opens its own list: through the hold between two scenes
      // the line keeps what it showed, its open list included.
      await page.keyboard.press("Escape");
      await listBecomes(page, false);
    }
  },

  "the list closes once the line shows all it has, and does not open again by itself": async (
    page,
  ) => {
    await resize(page, WIDE);
    await show(page, { agents: 0 });
    await show(page, { agents: 2 });
    await page.locator(PRESS).click();
    await listBecomes(page, true);
    // One agent alone reads its own activity beside its mark: nothing more to open.
    await show(page, { agents: 1 });
    await listBecomes(page, false);
    await show(page, { agents: 2 });
    await page.locator(PRESS).waitFor({ timeout: 5000 });
    assert.equal(await page.locator(PRESS).getAttribute("aria-expanded"), "false");
    assert.equal(await opened(page), 0);
  },

  "the opened list can be seen, whole and in front": async (page) => {
    for (const [agents, background] of [
      [8, 2],
      [0, 2],
      [1, 3],
    ]) {
      await resize(page, WIDE);
      await show(page, { agents: 0 });
      await show(page, { agents, background });
      await page.locator(PRESS).click();
      await listBecomes(page, true);
      // Past the opening motion, the list's own pixels are on top at its corners and center.
      await page.waitForFunction(
        (selector) => {
          const list = document.querySelector(selector);
          const box = list.getBoundingClientRect();
          const inset = 12;
          const points = [
            [box.left + box.width / 2, box.top + box.height / 2],
            [box.left + inset, box.top + inset],
            [box.right - inset, box.bottom - inset],
          ];
          return (
            box.width > 0 &&
            box.height > 0 &&
            points.every(([x, y]) => list.contains(document.elementFromPoint(x, y)))
          );
        },
        OPENED,
        { timeout: 5000 },
      );
      await page.keyboard.press("Escape");
      await listBecomes(page, false);
    }
  },

  "the opened list's command rows start under the agents' names": async (page) => {
    await resize(page, WIDE);
    await show(page, { agents: 0 });
    await show(page, { agents: 2, background: 2 });
    await page.locator(PRESS).click();
    await listBecomes(page, true);
    await page.waitForTimeout(SETTLE_MS / 4);
    const starts = await page.evaluate((selector) => {
      // The first text read in a row, so a mark's initial before it does not count.
      const textStart = (row) => {
        const walker = document.createTreeWalker(row, globalThis.NodeFilter.SHOW_TEXT);
        for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
          if (text.textContent.trim() === "") continue;
          if (text.parentElement.closest('[aria-hidden="true"]') !== null) continue;
          const range = document.createRange();
          range.selectNodeContents(text);
          return range.getBoundingClientRect().left;
        }
        return Number.NaN;
      };
      return [...document.querySelectorAll(`${selector} p`)].map(textStart);
    }, LIST);
    // Two agents in a turn, then two whose command runs under each.
    assert.equal(starts.length, 6, "the list shows every agent and command");
    const columns = new Set(starts.map(Math.round));
    assert.equal(columns.size, 1, `the rows start at ${[...columns].join(", ")} px`);
    await page.keyboard.press("Escape");
    await listBecomes(page, false);
  },

  "a clause that arrives opens its place instead of jumping in": async (page) => {
    await resize(page, WIDE);
    await show(page, { agents: 0 });
    await show(page, { agents: 1, waiting: 1 });
    await words(page);
    const widths = page.evaluate(
      (row) =>
        new Promise((done) => {
          const seen = [];
          const tick = () => {
            const clauses = [...document.querySelectorAll(`${row} [class*="clause"]`)].filter(
              (clause) => !clause.closest('[aria-hidden="true"]'),
            );
            if (clauses.length === 2) seen.push(clauses[1].getBoundingClientRect().width);
            if (seen.length < 16) requestAnimationFrame(tick);
            else done(seen);
          };
          requestAnimationFrame(tick);
        }),
      ROW,
    );
    // An agent at work adds its clause after the one that needs the owner.
    await show(page, { agents: 2, waiting: 1 });
    const opening = await widths;
    assert.ok(
      opening[0] < opening.at(-1) / 4,
      `its place opens from nothing: ${opening.join(", ")}`,
    );
    assert.ok(opening.at(-1) > 0, "its place ends open");
  },

  "the row keeps one height at any count and width": async (page) => {
    const heights = new Set();
    for (const width of [NARROW, 700, WIDE])
      for (const agents of [1, 2, 3, 5, 8])
        for (const background of [0, 2]) {
          await resize(page, width);
          await show(page, { agents, background });
          heights.add(
            await page.evaluate(
              (selector) => getComputedStyle(document.querySelector(selector)).height,
              ROW,
            ),
          );
        }
    assert.equal(heights.size, 1, `heights: ${[...heights].join(", ")}`);
  },
};

/**
 * Whether every word of the sentence sits in a box that ends what overflows it in an ellipsis:
 * the nearest box around each text that lays out as a block clips it and draws "…". A fading layer
 * that lays out as its own inline box would cut the words mid-word instead.
 */
const sentenceEllipsis = (page) =>
  page.evaluate((selector) => {
    const row = document.querySelector(selector);
    const sentence = [...row.querySelectorAll('[class*="sentence"]')].find(
      (part) => part.closest('[aria-hidden="true"]') === null,
    );
    if (sentence === undefined) return { overflows: false, ellipsis: true };
    const walker = document.createTreeWalker(sentence, globalThis.NodeFilter.SHOW_TEXT);
    let ellipsis = true;
    for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
      if (text.textContent.trim() === "") continue;
      let box = text.parentElement;
      while (box !== sentence && getComputedStyle(box).display.startsWith("inline"))
        box = box.parentElement;
      const style = getComputedStyle(box);
      if (style.textOverflow !== "ellipsis" || style.overflowX !== "hidden") ellipsis = false;
    }
    return { overflows: sentence.scrollWidth > sentence.clientWidth, ellipsis };
  }, ROW);

lineChecks["the sentence ends in an ellipsis where even its shortest form does not fit"] = async (
  page,
) => {
  let overflowed = 0;
  for (let width = 220; width >= 100; width -= 20) {
    await resize(page, width);
    await show(page, { agents: 0 });
    await show(page, { agents: 3, background: 3, command: "A long command" });
    await words(page);
    const { overflows, ellipsis } = await sentenceEllipsis(page);
    if (!overflows) continue;
    overflowed += 1;
    assert.ok(ellipsis, `at ${width} px the words are cut without an ellipsis`);
  }
  assert.ok(overflowed > 0, "no width made the sentence overflow");
};

/**
 * The sweep's window is three times as wide as its words, and a list that scrolls grew sideways by
 * it (Bora, 2026-12-29). The sentence is such a box: it clips, so its content's width is its own.
 */
lineChecks["the sweep adds no width to the box it stands in"] = async (page) => {
  let past = 0;
  for (const width of [240, 300, 360, 420]) {
    await resize(page, width);
    await show(page, { agents: 0 });
    await show(page, { agents: 1 });
    await words(page);
    const seen = await page.evaluate((selector) => {
      const swept = [...document.querySelectorAll(`${selector} [class*="unlit"]`)].find(
        (part) => part.closest('[class*="measure"]') === null,
      );
      const sentence = swept?.closest('[class*="sentence"]');
      if (sentence === undefined) return null;
      return {
        window: swept.offsetWidth,
        content: sentence.scrollWidth,
        room: sentence.clientWidth,
      };
    }, ROW);
    if (seen === null || seen.window <= seen.room) continue;
    past += 1;
    assert.ok(seen.content <= seen.room, `at ${width} px ${seen.content} px in ${seen.room} px`);
  }
  assert.ok(past > 0, "no width was narrower than the sweep's window");
};

/** The picture of the row's room, which holds the sentence and not the breathing dot. */
const picture = (page) => page.locator(`${ROW} [class*="room"]`).first().screenshot();

/**
 * Words cut short end in one whole ellipsis with nothing drawn over it. The sweep once drew the
 * whole words over it while every style said "ellipsis" (Mira, 2026-12-29), so this reads the
 * picture: at any moment of the sweep it is the one under reduced motion, which draws plain words.
 */
lineChecks["words cut short look like plain words, their ellipsis whole"] = async (page) => {
  let cut = 0;
  for (const width of [220, 160, 120]) {
    await resize(page, width);
    await show(page, { agents: 0 });
    await show(page, { agents: 3, background: 3, command: "A long command" });
    await words(page);
    if (!(await sentenceEllipsis(page)).overflows) continue;
    cut += 1;
    const drawn = [await picture(page)];
    await page.waitForTimeout(SETTLE_MS / 4);
    drawn.push(await picture(page));
    await page.emulateMedia({ reducedMotion: "reduce" });
    await settle(page);
    const plain = await picture(page);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    for (const each of drawn)
      assert.ok(each.equals(plain), `at ${width} px something is drawn over the cut words`);
  }
  assert.ok(cut > 0, "no width cut the words short");
};

/**
 * The browser draws an ellipsis in the color of the box that cuts, not of the words it cuts, so it
 * stood darker than quiet words (Mira, 2026-12-29). A sentence can hold the owner's turn beside
 * work, so the color is that of the clause at the room's end.
 */
lineChecks["the ellipsis has the color of the words it cuts"] = async (page) => {
  const seen = new Set();
  for (const waiting of [0, 1])
    for (const width of [260, 180, 100]) {
      await resize(page, width);
      await show(page, { agents: 0 });
      await show(page, { agents: 3, waiting });
      await words(page);
      const colors = await page.evaluate((selector) => {
        const sentence = [...document.querySelectorAll(`${selector} [class*="sentence"]`)].find(
          (part) => part.closest('[aria-hidden="true"]') === null,
        );
        const end = sentence.getBoundingClientRect().right;
        const clause = [...sentence.children].find(
          (part) => part.getBoundingClientRect().right > end,
        );
        if (clause === undefined) return null;
        const cut = clause.querySelector("[data-words]").firstElementChild;
        return { ellipsis: getComputedStyle(sentence).color, words: getComputedStyle(cut).color };
      }, ROW);
      if (colors === null) continue;
      seen.add(colors.words);
      assert.equal(colors.ellipsis, colors.words, `${waiting} waiting, at ${width} px`);
    }
  assert.equal(seen.size, 2, "both quiet words and the owner's turn were cut");
};

/** Every check of the working line, by name. */
export const workingLineChecks = {
  ...lineChecks,
  ...listWidthChecks({
    resize,
    show,
    settle,
    // One list holds everyone, so a count of lists is whether it is open.
    listsBecome: (page, count) => listBecomes(page, count > 0),
    lists: opened,
    sizes: { NARROW },
    at: { LIST: OPENED, ROW, PART: PRESS },
  }),
};
