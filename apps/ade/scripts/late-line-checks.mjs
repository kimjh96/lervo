// A second agent's line that comes late, between rows the conversation already shows, on the main
// area harness (Lervo ADE rooms, "Speakers"). Only that line and the agent's row right after it are
// named. Put in above the view, it moves no row in view, not even with the name of the first of
// them. Put in between the rows in view, it moves those under it down once, by its row and that name
// together, and at the live end it moves those over it up. Each is held at set moments of the motion.
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { DOWN_TOLERANCE, ROWS } from "./live-end-arrivals.mjs";
import { settle } from "./page-settle.mjs";

/** Where in its motion the line is held, as parts of the motion's time. */
const HELD_AT = [0, 0.25, 0.5, 1];
/** How far above the end a reader stands, in px. */
const READS_ABOVE_PX = 600;
/** The least way rows must move for the scene to judge how they do, in px: under a line's height. */
const LEAST_MOVE_PX = 20;
/** The agent whose rows were there, as the harness names it (`nameAgents`). */
const EARLIER_AGENT = "Ada";

/**
 * Where the line lands: how far up the reader stands, how much of the first row in view is left, and
 * how many rows in view stand over the line, from the first (0 or more) or from the last (below 0).
 */
const LANDS = {
  "far above the view": { up: READS_ABOVE_PX, over: 0, further: 4 },
  "right above the first row in view": { up: READS_ABOVE_PX, over: 0 },
  "right above a first row with little left in view": { up: READS_ABOVE_PX, left: 30, over: 0 },
  "among the rows in view": { up: READS_ABOVE_PX, over: 2 },
  "above the last row at the live end": { up: 0, over: -1 },
};

/** The rows in view, first to last: each one's index, and how much of it lies under the view's top. */
const inView = (page) =>
  page.evaluate((rows) => {
    const view = document.querySelector('[role="log"]').getBoundingClientRect();
    return [...document.querySelectorAll(rows)]
      .map((row) => ({ index: Number(row.dataset.index), box: row.getBoundingClientRect() }))
      .filter(({ box }) => box.bottom > view.top + 1 && box.top < view.bottom)
      .sort((one, other) => one.index - other.index)
      .map(({ index, box }) => ({ index, left: box.bottom - view.top }));
  }, ROWS);

/** Takes the reader where `lands` says, and answers where the line stands in the conversation. */
async function place(page, { up, left, over, further = 0 }) {
  const log = await page.locator('[role="log"]').boundingBox();
  await page.mouse.move(log.x + log.width / 2, log.y + log.height / 3);
  if (up > 0) await page.mouse.wheel(0, -up);
  await settle(page);
  if (left !== undefined) {
    await page.mouse.wheel(0, Math.round((await inView(page))[0].left - left));
    await settle(page);
  }
  const seen = await inView(page);
  return seen.at(over).index - further - 0.5;
}

/**
 * Brings the line in `at` and holds every motion it starts at each of `HELD_AT`. Answers how far the rows that were in view over and under the line have moved at each,
 * and how many rows name the agent that was there before.
 */
const holdLate = (page, at) =>
  page.evaluate(
    async ([rows, parts, joinsAt, name]) => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const log = document.querySelector('[role="log"]');
      const view = log.getBoundingClientRect();
      // A row's words end with it, while its name opens at its top.
      const endOf = (row) => row.getBoundingClientRect().bottom;
      const seen = [...document.querySelectorAll(rows)]
        .filter((row) => endOf(row) > view.top + 1 && row.getBoundingClientRect().top < view.bottom)
        .map((row) => ({ row, over: Number(row.dataset.index) < joinsAt, stood: endOf(row) }));
      const long = log.scrollHeight;
      globalThis.__mainArea.join(joinsAt, true);
      await globalThis.__until(
        () => log.scrollHeight !== long || seen.some(({ row, stood }) => endOf(row) !== stood),
        "the late line",
      );
      const motions = () => log.getAnimations({ subtree: true });
      await globalThis.__until(
        () => motions().every(({ startTime }) => startTime !== null),
        "the start of the line's motion",
      );
      const moves = motions();
      for (const move of moves) move.pause();
      const held = [];
      for (const part of parts) {
        for (const move of moves) move.currentTime = move.effect.getComputedTiming().endTime * part;
        await frame();
        await frame();
        const moved = (over) =>
          seen.flatMap((one) => (one.over === over ? [endOf(one.row) - one.stood] : []));
        held.push({ over: moved(true), under: moved(false) });
      }
      const names = [...document.querySelectorAll(rows)].filter((row) =>
        row.textContent.includes(name),
      ).length;
      return { held, names };
    },
    [ROWS, HELD_AT, at, EARLIER_AGENT],
  );

/** Whether each of `moved` is `px`, as far as whole pixels of a scroll tell. */
const allBy = (moved, px) => moved.every((by) => Math.abs(by - px) <= DOWN_TOLERANCE);

/** Asserts that `moving` rows went one way by the same way at each moment, and `still` ones stayed. */
function movedOnce(told, held, [still, moving], motion) {
  for (const at of held) {
    assert.ok(at[still].length > 0 && at[moving].length > 0, `${told}: no row on a side to judge`);
    assert.ok(allBy(at[still], 0), `${told}: a row that should stay moved`);
    assert.ok(allBy(at[moving], at[moving][0]), `${told}: the rows moved on different clocks`);
  }
  const [start, , half, end] = held.map((at) => Math.abs(at[moving][0]));
  assert.ok(end > LEAST_MOVE_PX, `${told}: the rows moved too little to judge`);
  if (!motion) {
    assert.ok(Math.abs(end - start) <= DOWN_TOLERANCE, `${told}: the rows moved with motion`);
    return;
  }
  assert.ok(start <= DOWN_TOLERANCE, `${told}: the rows moved before the line opened`);
  assert.ok(half > DOWN_TOLERANCE && half < end - DOWN_TOLERANCE, `${told}: no opening halfway`);
}

/** Each check of a late line by its name; `open` shows a conversation at rest at its end. */
export const lateLineChecks = (theme, open) =>
  ["with motion", "with Reduce Motion"].flatMap((how) =>
    Object.entries(LANDS).map(([where, lands]) => [
      `a second agent's late line ${where} names one row and moves none it should not, ${how}, in ${theme}`,
      async (page) => {
        const motion = how === "with motion";
        if (!motion) await page.emulateMedia({ reducedMotion: "reduce" });
        await open(page);
        await page.evaluate(() => globalThis.__mainArea.nameAgents());
        await settle(page);
        const { held, names } = await holdLate(page, await place(page, lands));
        const told = `${theme}: ${JSON.stringify({ held, names })}`;
        // A row named far above the view need not be mounted.
        assert.ok(
          names === 1 || (lands.further > 0 && names === 0),
          `${told}: named ${names} rows`,
        );
        if (lands.over === 0) {
          for (const { over, under } of held)
            assert.ok(allBy([...over, ...under], 0), `${told}: a row in view moved`);
          return;
        }
        movedOnce(told, held, lands.over < 0 ? ["under", "over"] : ["over", "under"], motion);
      },
    ]),
  );
