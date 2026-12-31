// A second agent's line that comes live after lines of a later time, on the main area harness (Lervo
// ADE rooms, "A line that comes late"). It goes under the last line, whatever its time: at the live
// end every row rises together by its height, held at set moments of the motion, and above the end no
// row in view moves.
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

/** The least way rows must move for the scene to judge how they do, in px: under a line's height. */
const LEAST_MOVE_PX = 20;
/** Where the time of a line that comes live lies: how many rows in view stand over it from the last. */
const COMES = {
  "of a time before the last row's": { up: 0, over: -1 },
  "of a time before the rows in view": { up: 0, over: 0, further: 4 },
};
/** How far above the end a reader stands as a line comes live, in px. */
const READS_AT_PX = [40, READS_ABOVE_PX];

/** The place of a reply that still grows, past every item shown, and in how many frames it grows. */
const GROWS_AT = 200;
const GROWS_TIMES = 12;
/** The least the reply must grow for the scene to judge the line under it, in px. */
const LEAST_GROWTH_PX = 60;

/** Asserts that every row in view rose together at each moment, and halfway only with `motion`. */
function roseOnce(told, held, motion) {
  for (const { over, under } of held) {
    const rows = [...over, ...under];
    assert.ok(rows.length > 1, `${told}: ${rows.length} rows in view are too few to judge`);
    assert.ok(allBy(rows, rows[0]), `${told}: the rows moved apart`);
  }
  const [start, , half, end] = held.map(({ over, under }) => -[...over, ...under][0]);
  assert.ok(end > LEAST_MOVE_PX, `${told}: the rows moved too little to judge`);
  if (!motion) {
    assert.ok(Math.abs(end - start) <= DOWN_TOLERANCE, `${told}: the rows moved with motion`);
    return;
  }
  assert.ok(start <= DOWN_TOLERANCE, `${told}: the rows moved before the line opened`);
  assert.ok(half > DOWN_TOLERANCE && half < end - DOWN_TOLERANCE, `${told}: no opening halfway`);
}

/** How many of the conversation's rows stand under the late agent's. */
const rowsUnderLate = (page) =>
  page.evaluate(
    ([rows, name]) => {
      const mounted = [...document.querySelectorAll(rows)];
      const late = mounted.find((row) => row.textContent.includes(name));
      if (late === undefined) return null;
      return mounted.filter((row) => Number(row.dataset.index) > Number(late.dataset.index)).length;
    },
    [ROWS, LATE_AGENT],
  );

/**
 * Has the reply that came at `GROWS_AT` take more words in each of `GROWS_TIMES` frames, and answers
 * how much taller it got, in px.
 */
const growReply = async (page) => {
  const height = () => page.evaluate(() => document.querySelector('[role="log"]').scrollHeight);
  const stood = await height();
  await page.evaluate(
    async ([at, times]) => {
      for (let grown = 0; grown < times; grown += 1) {
        globalThis.__mainArea.grow(at);
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    },
    [GROWS_AT, GROWS_TIMES],
  );
  await settle(page);
  return (await height()) - stood;
};

/** Each check of a late line by its name; `open` shows a conversation at rest at its end. */
export const lateLineChecks = (theme, open) => [
  ...["with motion", "with Reduce Motion"].flatMap((how) =>
    Object.entries(COMES).map(([when, lands]) => [
      `a second agent's line ${when} goes under the last row at the live end, ${how}, in ${theme}`,
      async (page) => {
        const motion = how === "with motion";
        if (!motion) await page.emulateMedia({ reducedMotion: "reduce" });
        await open(page);
        await page.evaluate(() => globalThis.__mainArea.nameAgents());
        await settle(page);
        const { held, names } = await holdLate(page, await place(page, lands), true);
        const told = `${theme}: ${JSON.stringify({ held, names })}`;
        roseOnce(told, held, motion);
        assert.equal(names, 0, `${told}: a row that was there took a name`);
        assert.equal(await rowsUnderLate(page), 0, `${told}: another row is the last`);
      },
    ]),
  ),
  ...READS_AT_PX.map((up) => [
    `a second agent's line of a time before the rows in view goes under the last row and moves none, ${up} px above the end, in ${theme}`,
    async (page) => {
      await open(page);
      await page.evaluate(() => globalThis.__mainArea.nameAgents());
      await settle(page);
      const at = await place(page, { up, over: 1 });
      const { held, names } = await holdLate(page, at, true);
      const told = `${theme}, ${up} px: ${JSON.stringify({ held, names })}`;
      for (const { over, under } of held) {
        const rows = [...over, ...under];
        assert.ok(rows.length > 1, `${told}: ${rows.length} rows in view are too few to judge`);
        assert.ok(allBy(rows, 0), `${told}: a row in view moved`);
      }
      assert.equal(names, 0, `${told}: a row that was there took a name`);
      await page.locator('[role="log"]').focus();
      await page.keyboard.press("End");
      await settle(page);
      assert.equal(await rowsUnderLate(page), 0, `${told}: another row is the last`);
    },
  ]),
  [
    `a second agent's line under a reply that still grows stays as it grows, at the live end, in ${theme}`,
    async (page) => {
      await open(page);
      await page.evaluate(() => globalThis.__mainArea.nameAgents());
      await page.evaluate((at) => globalThis.__mainArea.arrive("growing", at), GROWS_AT);
      await settle(page);
      await followLast(page);
      await page.evaluate((at) => globalThis.__mainArea.join(at, true), GROWS_AT - 0.5);
      await settle(page);
      assert.equal(await rowsUnderLate(page), 0, `${theme}: another row is the last`);
      const grew = await growReply(page);
      const lastMoved = await page.evaluate(() => globalThis.__lastMoved);
      const told = `${theme}: ${JSON.stringify({ grew, lastMoved })}`;
      assert.ok(grew > LEAST_GROWTH_PX, `${told}: the reply grew too little to judge`);
      assert.ok(lastMoved <= DOWN_TOLERANCE, `${told}: the line under it moved`);
    },
  ],
  [
    `a second agent's line that came live stands by its time once the conversation is reopened, in ${theme}`,
    async (page) => {
      await open(page);
      await page.evaluate(() => globalThis.__mainArea.nameAgents());
      const at = await place(page, { up: 0, over: -1 });
      await page.evaluate((joinsAt) => globalThis.__mainArea.join(joinsAt, true), at);
      await settle(page);
      assert.equal(await rowsUnderLate(page), 0, `${theme}: another row is the last`);
      await page.evaluate(() => globalThis.__mainArea.reopen());
      await settle(page);
      assert.equal(await rowsUnderLate(page), 1, `${theme}: the line is out of its time`);
    },
  ],
];
