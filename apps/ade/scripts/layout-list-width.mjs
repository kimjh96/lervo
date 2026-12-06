// The layout check's list widths (ADE craft rules, 1; Orin's review of #1320). An opened list over
// the working line is never wider than the line, nor than the window less its margins, however long
// its words, and it narrows with the line when the window narrows while it is open. A list rises
// from 0.98 of its size, so it is measured only once that motion has ended; measured mid-rise, a
// list a few pixels past an edge could read as inside it.
/* global document -- handed to the page */
import assert from "node:assert/strict";

/**
 * Waits for every motion that ends, such as a list's rise from 0.98 of its size, to end; a working
 * dot's breathing never ends, so it is left to run. A list is measured at its own size only after.
 */
const risen = (page) =>
  page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((motion) => motion.effect?.getComputedTiming().iterations !== Infinity)
        .map((motion) => motion.finished.catch(() => undefined)),
    ).then(() => undefined),
  );

/** How far the open list runs past the line's and the window's edges, in pixels; 0 when inside. */
const overrun = (page, listAt, rowAt) =>
  page.evaluate(
    ([list, row]) => {
      const box = document.querySelector(list).getBoundingClientRect();
      const line = document.querySelector(row).getBoundingClientRect();
      const width = document.documentElement.clientWidth;
      return {
        line: Math.max(box.right - line.right, line.left - box.left, 0),
        window: Math.max(box.right - width, -box.left, 0),
      };
    },
    [listAt, rowAt],
  );

/** The checks, given the layout check's helpers and the selectors of the line, its parts, and lists. */
export const listWidthChecks = ({ resize, show, settle, listsBecome, lists, sizes, at }) => {
  const { NARROW } = sizes;
  const { LIST, ROW, PART } = at;
  return {
    "an opened list never runs past the line or the window, however long its words": async (
      page,
    ) => {
      const command = "pnpm --filter everything run verify ".repeat(12);
      for (const width of [NARROW, 664, 720]) {
        await resize(page, width);
        await show(page, { agents: 0 });
        await show(page, { agents: 1, background: 2, command });
        await page.locator(PART).click();
        await listsBecome(page, 1);
        await risen(page);
        const past = await overrun(page, LIST, ROW);
        assert.ok(past.line <= 0.5, `at ${width} px it runs ${past.line} px past the line`);
        assert.ok(past.window <= 0.5, `at ${width} px it runs ${past.window} px past the window`);
        await page.keyboard.press("Escape");
        await listsBecome(page, 0);
      }
    },

    "an open list narrows with the line when the window narrows": async (page) => {
      const command = "pnpm --filter everything run verify ".repeat(12);
      await resize(page, 720);
      await show(page, { agents: 0 });
      await show(page, { agents: 1, background: 2, command });
      await page.locator(PART).click();
      await listsBecome(page, 1);
      await risen(page);
      for (const width of [480, 320]) {
        await resize(page, width);
        await settle(page);
        assert.equal(await lists(page), 1, `at ${width} px the list stays open`);
        const past = await overrun(page, LIST, ROW);
        assert.ok(
          past.line <= 0.5,
          `narrowed to ${width} px it runs ${past.line} px past the line`,
        );
        assert.ok(
          past.window <= 0.5,
          `narrowed to ${width} px it runs ${past.window} px past the window`,
        );
      }
      await page.keyboard.press("Escape");
      await listsBecome(page, 0);
    },
  };
};
