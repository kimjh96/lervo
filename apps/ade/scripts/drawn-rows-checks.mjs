// The checks of which rows a scroll and an arriving message draw in the main area harness (ADE
// convention, "Performance"). A step of a scroll mounts the next rows, and drew every row already
// mounted again in the same frame, out of the time a page's frame has in the app's window
// (pli_4077827d). So did each item that arrived, and the web view kept what that left behind
// (pli_a13603ae).
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { reloadServed } from "./harness-page.mjs";
import { LATE_MS, measured, SHOWN_FIRST } from "./history-reader.mjs";
import { REPOSITORY_ROOT } from "./interface-sources.mjs";
import { readTokensSync } from "./token-file.mjs";

/** The pages of a full window, all loaded, so the scroll brings no item. */
const PAGES = 6;
/** Far enough from the live end that the view has left it before the rows are counted. */
const LEAVES_END_PX = 600;
/** The steps the reader scrolls, and how far each goes: a row or two. */
const STEPS = 40;
const STEP_PX = 150;
/**
 * The frames without a commit after which a step is over. What a row shows is whole a commit or two
 * after the row mounts, and draws again to say so. A slow machine did that after a fixed two frames.
 */
const QUIET_FRAMES = 4;
/** The frames within which drawing comes to rest on any machine. Rows that draw in each never do. */
const RESTS_WITHIN = 600;
/** How long what a row shows is kept, once it is whole, before a change replaces it. */
const DWELL_MS = Number.parseInt(
  readTokensSync(REPOSITORY_ROOT, "drawn-rows-checks").motion.duration.dwell.$value,
  10,
);

/**
 * Opens the page again with React telling it of each commit, as it tells its developer tools, and
 * notes the rows that drew: those in which any component ran for the commit, the row's own or one it
 * holds. It notes the items that drew apart from their rows: those in which a component a row holds
 * ran. The app keeps no counter for this check, and its state is not touched.
 */
async function noteDrawnRows(page) {
  await page.addInitScript(() => {
    /** React's mark on a component that ran for the commit it stands in (`PerformedWork`). */
    const RAN = 1;
    let before = new Set();
    let standing = new Set();
    let drawn = new Set();
    /** The row each item stands in, by the item's ID, and the items that drew. */
    let items = new Map();
    let itemsDrawn = new Set();
    /** The frames since React last committed. */
    let quiet = 0;
    const indexOf = (fiber) => fiber?.memoizedProps?.["data-index"];
    /** The index of the row a component is: the one that gives its index to what it draws. */
    const rowAt = (fiber) => (indexOf(fiber) === undefined ? indexOf(fiber.child) : undefined);
    globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      inject: () => 1,
      onCommitFiberUnmount: () => {},
      onCommitFiberRoot: (_renderer, root) => {
        quiet = 0;
        const now = new Set();
        standing = new Set();
        items = new Map();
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
          const ran = !before.has(fiber) && (fiber.flags & RAN) !== 0;
          if (ran) drawn.add(row);
          const item = within === undefined ? undefined : fiber.memoizedProps?.item?.itemId;
          if (item === undefined) continue;
          items.set(item, row);
          if (ran) itemsDrawn.add(item);
        }
        before = now;
      },
    };
    /** Waits until `frames` frames in a row have passed without a commit, and fails past `within`. */
    globalThis.__drawingRests = async (frames, within) => {
      let passed = 0;
      for (quiet = 0; quiet < frames; quiet += 1) {
        if (passed === within) throw new Error(`the page still drew after ${within} frames`);
        passed += 1;
        await new Promise((next) => requestAnimationFrame(next));
      }
    };
    /**
     * The rows that stand now, and those that drew since this was last asked, by their index, and
     * the same of the items they hold.
     */
    globalThis.__takeRows = () => {
      const rows = {
        standing: [...standing],
        drawn: [...drawn],
        items: [...items],
        itemsDrawn: [...itemsDrawn],
      };
      drawn = new Set();
      itemsDrawn = new Set();
      return rows;
    };
  });
  await reloadServed(page);
  await page.waitForFunction(() => globalThis.__mainArea !== undefined);
}

/**
 * Scrolls up in steps, each once the last one's drawing rests, and counts the rows each step brings
 * and draws, and those it draws that stood before it. No item loads meanwhile, so a row keeps its
 * index.
 */
const scrollOn = (page) =>
  page.evaluate(
    async ([leaves, steps, px, frames, within]) => {
      const view = document.querySelector('[role="log"]');
      view.scrollBy(0, -leaves);
      await globalThis.__drawingRests(frames, within);
      let { standing } = globalThis.__takeRows();
      const seen = [];
      for (let step = 0; step < steps; step += 1) {
        const stood = new Set(standing);
        view.scrollBy(0, -px);
        await globalThis.__drawingRests(frames, within);
        const rows = globalThis.__takeRows();
        standing = rows.standing;
        const again = rows.drawn.filter((row) => stood.has(row)).length;
        seen.push({ brought: rows.drawn.length - again, again });
      }
      return seen;
    },
    [LEAVES_END_PX, STEPS, STEP_PX, QUIET_FRAMES, RESTS_WITHIN],
  );

/**
 * Brings rows with one scroll, and counts those that draw once it has come to rest, with nothing
 * happening, while the dwell of what the new ones show passes.
 */
const drawnAtRest = (page) =>
  page.evaluate(
    async ([px, frames, within, dwellMs]) => {
      globalThis.__takeRows();
      document.querySelector('[role="log"]').scrollBy(0, -px);
      await globalThis.__drawingRests(frames, within);
      const { drawn: brought } = globalThis.__takeRows();
      // The rows that stand began their dwell before this timer, so theirs is over first.
      await new Promise((ended) => setTimeout(ended, dwellMs));
      await globalThis.__drawingRests(frames, within);
      return { brought: brought.length, drawn: globalThis.__takeRows().drawn.length };
    },
    [LEAVES_END_PX, QUIET_FRAMES, RESTS_WITHIN, DWELL_MS],
  );

/** What arrives at the live end, one at a time and each later than every item shown. */
const ARRIVING = ["tool", "tool", "reply", "message", "reply", "tool", "message", "tool"];
const ARRIVE_AT = 10_000;

/**
 * Brings each arrival once the last one's drawing rests, and counts the rows and the items that
 * draw and stood before it, and the items whose row it gave another index. The view stands at the
 * live end.
 */
const arriveOn = (page) =>
  page.evaluate(
    async ([arriving, from, frames, within]) => {
      await globalThis.__drawingRests(frames, within);
      let { standing, items } = globalThis.__takeRows();
      const seen = [];
      for (const [at, kind] of arriving.entries()) {
        const stood = new Set(standing);
        const stoodIn = new Map(items);
        globalThis.__mainArea.arrive(kind, from + at);
        await globalThis.__drawingRests(frames, within);
        const rows = globalThis.__takeRows();
        ({ standing, items } = rows);
        seen.push({
          kind,
          brought: rows.itemsDrawn.filter((item) => !stoodIn.has(item)).length,
          rowsAgain: rows.drawn.filter((row) => stood.has(row)),
          itemsAgain: rows.itemsDrawn.filter((item) => stoodIn.has(item)),
          moved: items.filter(([item, row]) => stoodIn.has(item) && stoodIn.get(item) !== row)
            .length,
        });
      }
      return seen;
    },
    [ARRIVING, ARRIVE_AT, QUIET_FRAMES, RESTS_WITHIN],
  );

/** Shows a conversation of `shown` items that `agents` others joined, and what arrivals draw in it. */
async function arrivalsIn(page, settle, shown, agents) {
  await noteDrawnRows(page);
  await page.evaluate((messages) => globalThis.__mainArea.show(messages, "light"), shown);
  await settle(page);
  if (agents > 0) await page.evaluate((many) => globalThis.__mainArea.joinPages(many), agents);
  await settle(page);
  await measured(page);
  const seen = await arriveOn(page);
  for (const { kind, brought, itemsAgain } of seen) {
    assert.ok(brought > 0, `the page counted no item for a ${kind} that arrived`);
    assert.deepEqual(itemsAgain, [], `a ${kind} that arrived drew items that were there`);
  }
  return seen;
}

/** An arrival draws its own row alone, with `agents` others in the conversation. */
const arrivalCheck = (settle, agents) => [
  `an item that arrives draws its own row and none that were there, with ${agents} other agents`,
  async (page) => {
    for (const { kind, rowsAgain } of await arrivalsIn(page, settle, SHOWN_FIRST, agents))
      assert.deepEqual(rowsAgain, [], `a ${kind} that arrived drew rows that were there`);
  },
];

/** A full window drops its oldest item for each arrival, so the rows that stand change index. */
const fullWindowCheck = (settle) => [
  "an item that arrives in a full window draws no item that was there",
  async (page) => {
    const seen = await arrivalsIn(page, settle, PAGES * SHOWN_FIRST, 0);
    assert.ok(
      seen.some(({ moved }) => moved > 0),
      "no arrival moved a row's index, so the window was not full",
    );
  },
];

/** Each check by its name. */
export const drawnRowsChecks = (settle) => [
  [
    "a row that has come to rest does not draw again by itself",
    async (page) => {
      await noteDrawnRows(page);
      await page.evaluate((shown) => globalThis.__mainArea.show(shown, "light"), SHOWN_FIRST);
      await settle(page);
      const { brought, drawn } = await drawnAtRest(page);
      assert.ok(brought > 0, "the page counted no row that the scroll brought and drew");
      assert.equal(drawn, 0, `${drawn} rows drew again after the scroll that drew ${brought}`);
    },
  ],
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
  arrivalCheck(settle, 0),
  arrivalCheck(settle, 2),
  fullWindowCheck(settle),
];
