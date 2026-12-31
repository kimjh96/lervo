// A second agent's line that a page brings between rows the conversation already shows, on the main
// area harness (Lervo ADE rooms, "A line a page brings"). It goes in by its time. Its place above the
// view moves no row in view, not even with the name of the first of them, and between the rows in view
// it waits: it goes in once its place has left the view, as the reader comes to the end, or with a
// jump there.
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import {
  allBy,
  followLast,
  holdLate,
  LATE_AGENT,
  place,
  READS_ABOVE_PX,
} from "./late-line-page.mjs";
import { DOWN_TOLERANCE, ROWS } from "./live-end-arrivals.mjs";
import { settle } from "./page-settle.mjs";

/** How far above the end they stand with rows in view that the live end shows too, in px. */
const READS_LOW_PX = 150;
/** How far above it they still stand once a place they read has left the view over its top, in px. */
const READS_NEAR_END_PX = 60;

/**
 * Where a page's line lands above the view: how much of the first row in view is left, and how many
 * rows of the owner's stand between it and the row it names.
 */
const LANDS = {
  "far above the view": { up: READS_ABOVE_PX, over: 0, further: 4 },
  "right above the first row in view": { up: READS_ABOVE_PX, over: 0 },
  "right above a first row with little left in view": {
    up: READS_ABOVE_PX,
    left: 30,
    over: 0,
  },
};

/** Where a line lands between the rows in view: with little left of the first of them, and among them. */
const WAITS_AT = {
  "among the rows in view": { up: READS_ABOVE_PX, over: 2 },
  "right under the last of the first row in view": {
    up: READS_ABOVE_PX,
    left: 10,
    over: 1,
  },
  // Its own place is above the view, and the reply it names in it.
  "over the owner's message the view begins with": {
    up: READS_ABOVE_PX,
    over: 0,
    owner: true,
  },
  // Its place leaves the view under the reply card, as the reader scrolls up.
  "low in view, where the live end shows it too": {
    up: READS_LOW_PX,
    over: 5,
    leavesBy: -300,
  },
};
/** How long a line that waits is watched, in ms: past every entrance. */
const WATCHED_MS = 400;
/** How long a scroll must stand still before the reader is taken to have stopped, in frames. */
const STILL_FRAMES = 3;

/**
 * Waits for the scroll to stand still, and follows the rows in view from there for `WATCHED_MS`.
 * Answers the furthest any of them moved, whether the late line showed as the
 * scroll stood still and at the end, how many motions ran, and how far the view ends from the end.
 */
const followRows = (page) =>
  page.evaluate(
    async ([rows, name, watched, still]) => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const log = document.querySelector('[role="log"]');
      const late = () =>
        [...document.querySelectorAll(rows)].some((row) => row.textContent.includes(name));
      for (let stood = 0, was = log.scrollTop; stood < still; was = log.scrollTop) {
        await frame();
        stood = log.scrollTop === was ? stood + 1 : 0;
      }
      const view = log.getBoundingClientRect();
      const endOf = (row) => row.getBoundingClientRect().bottom;
      const seen = [...document.querySelectorAll(rows)]
        .filter((row) => endOf(row) > view.top + 1 && row.getBoundingClientRect().top < view.bottom)
        .map((row) => ({ row, stood: endOf(row) }));
      const before = late();
      let moved = 0;
      let motions = 0;
      for (const until = performance.now() + watched; performance.now() < until;) {
        await frame();
        const by = seen.map(({ row, stood }) => Math.abs(endOf(row) - stood));
        moved = Math.max(moved, ...by);
        motions = Math.max(motions, log.getAnimations({ subtree: true }).length);
      }
      const fromEnd = log.scrollHeight - log.clientHeight - log.scrollTop;
      return { moved, before, after: late(), motions, fromEnd };
    },
    [ROWS, LATE_AGENT, WATCHED_MS, STILL_FRAMES],
  );

/**
 * What lets a line in that waits, what the reader sees of it then, and the way in that the record of
 * late lines names.
 */
const LETS_IN = {
  "once its place has left the view, with no row moving": {
    went: ({ leavesBy }) => (leavesBy === undefined ? "above" : "below"),
    async lets(page, told, { leavesBy }) {
      const fromEnd = await page
        .locator('[role="log"]')
        .evaluate((log) => log.scrollHeight - log.clientHeight - log.scrollTop);
      await page.mouse.wheel(0, leavesBy ?? fromEnd - READS_NEAR_END_PX);
      const { moved, before, after } = await followRows(page);
      assert.ok(!before, `${told}: it went in before the scroll came to rest`);
      assert.ok(after, `${told}: it still waits, though its place left the view`);
      assert.ok(moved <= DOWN_TOLERANCE, `${told}: a row in view moved by ${moved} px`);
    },
  },
  "as the reader scrolls to the end, opening its space": {
    went: () => "end",
    async lets(page, told) {
      await followLast(page);
      await page.mouse.wheel(0, 2 * READS_ABOVE_PX);
      const { fromEnd } = await followRows(page);
      const lastMoved = await page.evaluate(() => globalThis.__lastMoved);
      assert.ok(lastMoved <= DOWN_TOLERANCE, `${told}: the last row moved by ${lastMoved} px`);
      assert.ok(fromEnd <= DOWN_TOLERANCE, `${told}: the view stands ${fromEnd} px from the end`);
    },
  },
  "with a jump to the end, moving nothing after it": {
    went: () => "jump",
    async lets(page, told) {
      await page.locator('[role="log"]').focus();
      await page.keyboard.press("End");
      const { moved, before, fromEnd } = await followRows(page);
      assert.ok(before, `${told}: it was not in the frame that showed the end`);
      assert.ok(moved <= DOWN_TOLERANCE, `${told}: a row moved by ${moved} px after the jump`);
      assert.ok(fromEnd <= DOWN_TOLERANCE, `${told}: the view stands ${fromEnd} px from the end`);
    },
  },
};

/** The checks of a line that waits, by name. */
const waitingLineChecks = (theme, open) =>
  Object.entries(WAITS_AT).flatMap(([where, lands]) =>
    Object.entries(LETS_IN).map(([when, { went, lets }]) => [
      `a second agent's line that a page brings ${where} waits, and goes in ${when}, in ${theme}`,
      async (page) => {
        await open(page);
        await page.evaluate(() => globalThis.__mainArea.nameAgents());
        await settle(page);
        const at = await place(page, lands);
        await page.evaluate((joinsAt) => globalThis.__mainArea.join(joinsAt), at);
        const { moved, after, motions } = await followRows(page);
        const told = `${theme}, ${where}`;
        assert.ok(!after && motions === 0, `${told}: it went in while its place was in view`);
        assert.equal(moved, 0, `${told}: a row in view moved by ${moved} px`);
        const recorded = () => page.evaluate(() => globalThis.__mainArea.takeLateLines());
        assert.deepEqual(await recorded(), [], `${told}: it was recorded before it went in`);
        await lets(page, told, lands);
        const record = await recorded();
        assert.deepEqual(
          record.map((line) => line.went),
          [went(lands)],
          `${told}: the record is ${JSON.stringify(record)}`,
        );
        assert.ok(record[0].waitedMs >= WATCHED_MS, `${told}: ${JSON.stringify(record)}`);
      },
    ]),
  );

/** Each check of a page's line by its name; `open` shows a conversation at rest at its end. */
export const pageLineChecks = (theme, open) => [
  ...waitingLineChecks(theme, open),
  ...Object.entries(LANDS).map(([where, lands]) => [
    `a second agent's line that a page brings ${where} names one row and moves none in view, in ${theme}`,
    async (page) => {
      await open(page);
      await page.evaluate(() => globalThis.__mainArea.nameAgents());
      await settle(page);
      const { held, names } = await holdLate(page, await place(page, lands), false);
      const told = `${theme}: ${JSON.stringify({ held, names })}`;
      // A row named far above the view need not be mounted.
      assert.ok(names === 1 || (lands.further > 0 && names === 0), `${told}: named ${names} rows`);
      for (const { over, under } of held)
        assert.ok(allBy([...over, ...under], 0), `${told}: a row in view moved`);
    },
  ]),
];
