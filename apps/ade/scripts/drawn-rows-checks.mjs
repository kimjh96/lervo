// The check of which rows a scroll draws in the main area harness (ADE convention, "Performance"). A
// step of a scroll mounts the next rows, and drew every row already mounted again in the same frame,
// out of the time a page's frame has in the app's window (pli_4077827d).
/* global document, Element, MutationObserver, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { LATE_MS, measured, SHOWN_FIRST } from "./history-reader.mjs";

/** The pages of a full window, all loaded, so the scroll brings no item. */
const PAGES = 6;
/** Far enough from the live end that the view has left it before the rows are counted. */
const LEAVES_END_PX = 600;
/** The steps the reader scrolls, and how far each goes: a flick's pace, a row or two a frame. */
const STEPS = 40;
const STEP_PX = 150;

/**
 * Opens the page again with React telling it of each commit, as it tells its developer tools, and
 * counts the rows that drew: those whose component ran for the commit. The app keeps no counter for
 * this check, and its state is not touched.
 */
async function countDrawnRows(page) {
  await page.addInitScript(() => {
    /** React's mark on a component that ran for the commit it stands in (`PerformedWork`). */
    const RAN = 1;
    let before = new Set();
    let drawn = 0;
    const holdsIndex = (fiber) => fiber?.memoizedProps?.["data-index"] !== undefined;
    /** The component a row is: the one that gives its index to what it draws. */
    const isRow = (fiber) => !holdsIndex(fiber) && holdsIndex(fiber.child);
    globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      inject: () => 1,
      onCommitFiberUnmount: () => {},
      onCommitFiberRoot: (_renderer, root) => {
        const now = new Set();
        const left = [root.current];
        while (left.length > 0) {
          const fiber = left.pop();
          if (fiber.sibling) left.push(fiber.sibling);
          if (fiber.child) left.push(fiber.child);
          if (!isRow(fiber)) continue;
          now.add(fiber);
          // A part of the tree the commit did not visit keeps its fibers, and their old marks.
          if (!before.has(fiber) && (fiber.flags & RAN) !== 0) drawn += 1;
        }
        before = now;
      },
    };
    globalThis.__takeDrawnRows = () => {
      const rows = drawn;
      drawn = 0;
      return rows;
    };
  });
  await page.reload();
  await page.waitForFunction(() => globalThis.__mainArea !== undefined);
}

/** Scrolls up a step a frame, and counts the rows each step mounts and those it draws. */
const scrollOn = (page) =>
  page.evaluate(
    async ([leaves, steps, px]) => {
      const view = document.querySelector('[role="log"]');
      const painted = async () => {
        for (let frame = 0; frame < 2; frame += 1)
          await new Promise((next) => requestAnimationFrame(next));
      };
      view.scrollBy(0, -leaves);
      await painted();
      let mounted = 0;
      new MutationObserver((changes) => {
        for (const { addedNodes } of changes)
          for (const node of addedNodes)
            if (node instanceof Element && node.matches("[data-index]")) mounted += 1;
      }).observe(view, { childList: true, subtree: true });
      await painted();
      globalThis.__takeDrawnRows();
      const seen = [];
      for (let step = 0; step < steps; step += 1) {
        mounted = 0;
        view.scrollBy(0, -px);
        await painted();
        seen.push({ mounted, drawn: globalThis.__takeDrawnRows() });
      }
      return seen;
    },
    [LEAVES_END_PX, STEPS, STEP_PX],
  );

/** Each check by its name. */
export const drawnRowsChecks = (settle) => [
  [
    "a step of a scroll draws the rows it mounts and none that were there",
    async (page) => {
      await countDrawnRows(page);
      await page.evaluate((shown) => globalThis.__mainArea.show(shown, "light"), SHOWN_FIRST);
      await settle(page);
      await page.evaluate(
        (history) => globalThis.__mainArea.readBack(...history),
        [PAGES, LATE_MS, PAGES],
      );
      await settle(page);
      await measured(page);
      const seen = await scrollOn(page);
      const mounted = seen.reduce((sum, step) => sum + step.mounted, 0);
      const drawn = seen.reduce((sum, step) => sum + step.drawn, 0);
      assert.ok(mounted > 0, "the scroll mounted no row");
      assert.ok(drawn > 0, "the page counted no row that drew");
      const again = seen.filter((step) => step.drawn > step.mounted);
      assert.equal(
        again.length,
        0,
        `${again.length} of ${STEPS} steps drew rows already there: ${drawn} rows drew for ${mounted} mounted`,
      );
    },
  ],
];
