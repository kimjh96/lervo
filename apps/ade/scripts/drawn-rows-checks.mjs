// The check of which rows a scroll draws in the main area harness (ADE convention, "Performance"). A
// step of a scroll mounts the next rows, and drew every row already mounted again in the same frame,
// out of the time a page's frame has in the app's window (pli_4077827d).
/* global document, requestAnimationFrame -- handed to the page */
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
 * notes the rows that drew: those in which any component ran for the commit, the row's own or one it
 * holds. The app keeps no counter for this check, and its state is not touched.
 */
async function noteDrawnRows(page) {
  await page.addInitScript(() => {
    /** React's mark on a component that ran for the commit it stands in (`PerformedWork`). */
    const RAN = 1;
    let before = new Set();
    let standing = new Set();
    let drawn = new Set();
    const indexOf = (fiber) => fiber?.memoizedProps?.["data-index"];
    /** The index of the row a component is: the one that gives its index to what it draws. */
    const rowAt = (fiber) => (indexOf(fiber) === undefined ? indexOf(fiber.child) : undefined);
    globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      inject: () => 1,
      onCommitFiberUnmount: () => {},
      onCommitFiberRoot: (_renderer, root) => {
        const now = new Set();
        standing = new Set();
        const left = [{ fiber: root.current, within: undefined }];
        while (left.length > 0) {
          const { fiber, within } = left.pop();
          if (fiber.sibling) left.push({ fiber: fiber.sibling, within });
          const row = within ?? rowAt(fiber);
          if (fiber.child) left.push({ fiber: fiber.child, within: row });
          if (row === undefined) continue;
          now.add(fiber);
          standing.add(row);
          // A part of the tree the commit did not visit keeps its fibers, and their old marks.
          if (!before.has(fiber) && (fiber.flags & RAN) !== 0) drawn.add(row);
        }
        before = now;
      },
    };
    /** The rows that stand now, and those that drew since this was last asked, by their index. */
    globalThis.__takeRows = () => {
      const rows = { standing: [...standing], drawn: [...drawn] };
      drawn = new Set();
      return rows;
    };
  });
  await page.reload();
  await page.waitForFunction(() => globalThis.__mainArea !== undefined);
}

/**
 * Scrolls up a step a frame, and counts the rows each step brings and draws, and those it draws that
 * stood before it. No item loads meanwhile, so a row keeps its index.
 */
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
      let { standing } = globalThis.__takeRows();
      const seen = [];
      for (let step = 0; step < steps; step += 1) {
        const stood = new Set(standing);
        view.scrollBy(0, -px);
        await painted();
        const rows = globalThis.__takeRows();
        standing = rows.standing;
        const again = rows.drawn.filter((row) => stood.has(row)).length;
        seen.push({ brought: rows.drawn.length - again, again });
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
      await noteDrawnRows(page);
      await page.evaluate((shown) => globalThis.__mainArea.show(shown, "light"), SHOWN_FIRST);
      await settle(page);
      await page.evaluate(
        (history) => globalThis.__mainArea.readBack(...history),
        [PAGES, LATE_MS, PAGES],
      );
      await settle(page);
      await measured(page);
      const seen = await scrollOn(page);
      const brought = seen.reduce((sum, step) => sum + step.brought, 0);
      const again = seen.reduce((sum, step) => sum + step.again, 0);
      assert.ok(brought > 0, "the page counted no row that the scroll brought and drew");
      assert.equal(
        again,
        0,
        `${seen.filter((step) => step.again > 0).length} of ${STEPS} steps drew rows already there: ${again} rows drew again beside the ${brought} the scroll brought`,
      );
    },
  ],
];
