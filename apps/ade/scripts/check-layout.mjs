// The layout check (Lervo ADE rooms, "The working line"). It builds the page of `harness/layout`,
// opens it in a headless WebKit, and checks what only a real layout shows: the working line unfolds
// when the window widens, an opened list stays open while an agent's activity changes, and the row
// keeps one height. It also opens and folds a message nobody can tell the agent got, whose caret
// must stay while it is open, and keeps each tool line to one line (`layout-tool-lines.mjs`).
// Fonts differ between machines, so no check names a width in pixels.
//
// Without the setting below, the install also removes browsers in the shared folder that it takes
// for unused, such as another tool's.
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-layout.mjs
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildPage, serve, webkit } from "./harness-page.mjs";
import { toolLineChecks } from "./layout-tool-lines.mjs";

const HEIGHT = 900;
const NARROW = 220;
const WIDE = 1600;
const ROW = '[role="status"] + div';
const CHIP = `${ROW} > span:not([aria-hidden]) button[aria-label]`;
const PART = `${ROW} > span:not([aria-hidden]) button:not([aria-label])`;
const LIST = '[role="region"]';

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

/** The row's shown words, without the stages laid out only to measure. */
const words = (page) =>
  page.evaluate((selector) => {
    const row = document.querySelector(selector).cloneNode(true);
    for (const hidden of row.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
    return row.textContent;
  }, ROW);

const lists = (page) => page.locator(LIST).count();

/** Waits for a list to finish opening or closing. */
const listsBecome = (page, count) =>
  page.waitForFunction(
    ([selector, wanted]) => document.querySelectorAll(selector).length === wanted,
    [LIST, count],
    { timeout: 5000 },
  );

const checks = {
  "the line folds in a narrow window and unfolds when the window widens": async (page) => {
    for (const background of [0, 3]) {
      await resize(page, WIDE);
      await show(page, { agents: 0 });
      await show(page, { agents: 8, background });
      const full = await words(page);
      await resize(page, NARROW);
      const folded = await words(page);
      assert.notEqual(folded, full, `with ${background} in the background it folds`);
      await resize(page, WIDE);
      assert.equal(await words(page), full, `with ${background} in the background it unfolds`);
    }
  },

  "an open list stays open, and its chip in place, while an activity changes": async (page) => {
    for (const agents of [2, 3, 4]) {
      await resize(page, NARROW);
      await show(page, { agents: 0 });
      await show(page, { agents });
      assert.equal(await page.locator(CHIP).count(), 1, `${agents} agents fold into a chip`);
      await page.locator(CHIP).click();
      await listsBecome(page, 1);
      const missing = await page.evaluate(
        ([chip, scene]) =>
          new Promise((done) => {
            let left = 20;
            let frames = 0;
            const look = () => {
              if (document.querySelector(chip) === null) frames += 1;
              if ((left -= 1) === 0) done(frames);
              else requestAnimationFrame(look);
            };
            globalThis.__layout.show(scene);
            look();
          }),
        [CHIP, { agents, changed: true }],
      );
      assert.equal(missing, 0, `${agents} agents: no frame loses the chip`);
      assert.equal(await page.locator(CHIP).getAttribute("aria-expanded"), "true");
      assert.equal(await lists(page), 1, `${agents} agents: the list stays open`);
    }
  },

  "the list closes when its chip goes, and does not open again by itself": async (page) => {
    await resize(page, NARROW);
    await show(page, { agents: 0 });
    await show(page, { agents: 3 });
    await page.locator(CHIP).click();
    await listsBecome(page, 1);
    await resize(page, WIDE);
    // A wide line names everyone: the chip fades out with its space instead of dropping out.
    await page.waitForFunction(
      (selector) => document.querySelectorAll(selector).length === 0,
      CHIP,
      {
        timeout: 5000,
      },
    );
    await listsBecome(page, 0);
    await resize(page, NARROW);
    assert.equal(await page.locator(CHIP).getAttribute("aria-expanded"), "false");
    assert.equal(await lists(page), 0);
  },

  "each opened list can be seen, whole and in front": async (page) => {
    for (const [button, agents, background] of [
      [CHIP, 8, 2],
      [PART, 8, 2],
      [PART, 0, 2],
      [PART, 1, 3],
    ]) {
      await resize(page, WIDE);
      await show(page, { agents: 0 });
      await show(page, { agents, background });
      await page.locator(button).click();
      await listsBecome(page, 1);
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
        LIST,
        { timeout: 5000 },
      );
      await page.keyboard.press("Escape");
      await listsBecome(page, 0);
    }
  },

  "an opened list never runs past the line, however long its words": async (page) => {
    const command = "pnpm --filter everything run verify ".repeat(12);
    for (const width of [NARROW, 664, 720]) {
      await resize(page, width);
      await show(page, { agents: 0 });
      await show(page, { agents: 1, background: 2, command });
      await page.locator(PART).click();
      await listsBecome(page, 1);
      const past = await page.evaluate(
        ([list, row]) =>
          document.querySelector(list).getBoundingClientRect().right -
          document.querySelector(row).getBoundingClientRect().right,
        [LIST, ROW],
      );
      assert.ok(past <= 0.5, `at ${width} px it runs ${past} px past the line`);
      await page.keyboard.press("Escape");
      await listsBecome(page, 0);
    }
  },

  "one list is open at a time": async (page) => {
    await resize(page, WIDE);
    await show(page, { agents: 0 });
    await show(page, { agents: 8, background: 2 });
    await page.locator(CHIP).click();
    await listsBecome(page, 1);
    await page.locator(PART).click();
    await page.locator(`${PART}[aria-expanded="true"]`).waitFor({ timeout: 5000 });
    await listsBecome(page, 1);
    assert.equal(await page.locator(CHIP).getAttribute("aria-expanded"), "false");
    await page.keyboard.press("Escape");
    await listsBecome(page, 0);
  },

  "an agent that joins, or leaves and comes back, opens its place instead of jumping in": async (
    page,
  ) => {
    await resize(page, WIDE);
    await show(page, { agents: 0 });
    // The third agent is on the line from the start, leaves, and comes back.
    await show(page, { agents: 3 });
    await show(page, { agents: 2 });
    await page.waitForTimeout(400);
    const widths = page.evaluate(
      (row) =>
        new Promise((done) => {
          const seen = [];
          const tick = () => {
            const entries = [...document.querySelectorAll(`${row} [class*="entry"]`)].filter(
              (entry) => !entry.closest('[aria-hidden="true"]'),
            );
            if (entries.length === 3) seen.push(entries[1].getBoundingClientRect().width);
            if (seen.length < 16) requestAnimationFrame(tick);
            else done(seen);
          };
          requestAnimationFrame(tick);
        }),
      ROW,
    );
    await show(page, { agents: 3 });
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
 * Whether every word of the background part sits in a box that ends what overflows it in an
 * ellipsis: the nearest box around each text that lays out as a block clips it and draws "…".
 * A fading layer that lays out as its own inline box would cut the words mid-word instead.
 */
const backgroundEllipsis = (page) =>
  page.evaluate((selector) => {
    // The words are the toggle's one part read aloud; the caret beside them is hidden.
    const toggle = document.querySelector(selector);
    const label = [...(toggle?.children ?? [])].find((part) => !part.hasAttribute("aria-hidden"));
    if (label === undefined) return { overflows: false, ellipsis: true };
    const walker = document.createTreeWalker(label, globalThis.NodeFilter.SHOW_TEXT);
    let ellipsis = true;
    for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
      if (text.textContent.trim() === "") continue;
      let box = text.parentElement;
      while (box !== label && getComputedStyle(box).display.startsWith("inline"))
        box = box.parentElement;
      const style = getComputedStyle(box);
      if (style.textOverflow !== "ellipsis" || style.overflowX !== "hidden") ellipsis = false;
    }
    const boxes = [label, ...label.querySelectorAll("*")];
    return { overflows: boxes.some((box) => box.scrollWidth > box.clientWidth), ellipsis };
  }, PART);

checks["the background part's words end in an ellipsis where even the last stage does not fit"] =
  async (page) => {
    let overflowed = 0;
    for (let width = 220; width >= 100; width -= 20) {
      await resize(page, width);
      await show(page, { agents: 0 });
      await show(page, { agents: 1, background: 3, command: "A long command" });
      const { overflows, ellipsis } = await backgroundEllipsis(page);
      if (!overflows) continue;
      overflowed += 1;
      assert.ok(ellipsis, `at ${width} px the words are cut without an ellipsis`);
    }
    assert.ok(overflowed > 0, "no width made the background part's words overflow");
  };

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

checks["an unsure message the person opens keeps its caret and folds again"] = async (page) => {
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
  assert.ok(Math.abs(folded.height - closed.height) < 1, `folded again, it is ${folded.height} px`);
  await page.evaluate((text) => globalThis.__layout.unsure(text, true), LONG);
  await page.waitForTimeout(100);
  assert.equal((await unsureState(page)).caret, "true", "a message left open shows no caret");
  await page.evaluate(() => globalThis.__layout.unsure("Fix the build.", false));
  await page.waitForTimeout(100);
  assert.equal((await unsureState(page)).caret, null, "a message that fits has a caret");
};

Object.assign(checks, toolLineChecks);

const directory = mkdtempSync(join(tmpdir(), "lervo-layout-"));
let failed = 0;
try {
  await buildPage("layout", directory);
  const site = await serve(directory);
  const browser = await (await webkit()).launch();
  try {
    for (const [name, check] of Object.entries(checks)) {
      const page = await browser.newPage({ viewport: { width: WIDE, height: HEIGHT } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      try {
        await page.goto(site.url);
        await page.waitForFunction(() => globalThis.__layout !== undefined);
        await check(page);
        assert.deepEqual(errors, []);
        process.stdout.write(`ok      ${name}\n`);
      } catch (error) {
        failed += 1;
        process.stdout.write(`FAILED  ${name}\n        ${error.message}\n`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
    site.close();
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
process.exitCode = failed === 0 ? 0 : 1;
