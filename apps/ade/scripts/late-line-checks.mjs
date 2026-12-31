// A second agent's line that comes late, between rows the conversation already shows, on the main
// area harness (Lervo ADE rooms, "Speakers" and "A line that comes late"). Only that line and the
// agent's row right after it are named. Put in above the view, it moves no row in view, not even with
// the name of the first of them. At the live end it moves those over it up, by its row and that name
// together, held at set moments of the motion. Between the rows in view it waits, and moves none:
// it goes in once its place has left the view, as the reader comes to the end, or with a jump there.
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { DOWN_TOLERANCE, ROWS } from "./live-end-arrivals.mjs";
import { settle } from "./page-settle.mjs";

/** Where in its motion the line is held, as parts of the motion's time. */
const HELD_AT = [0, 0.25, 0.5, 1];
/** How far above the end a reader stands, in px. */
const READS_ABOVE_PX = 600;
/** How far above it they stand with rows in view that the live end shows too, in px. */
const READS_LOW_PX = 150;
/** How far above it they still stand once a place they read has left the view over its top, in px. */
const READS_NEAR_END_PX = 60;
/** The least way rows must move for the scene to judge how they do, in px: under a line's height. */
const LEAST_MOVE_PX = 20;
/** The agent whose rows were there, and the one whose line comes late, as the harness names them. */
const EARLIER_AGENT = "Ada";
const LATE_AGENT = "Ben";

/**
 * Where the line lands: how far up the reader stands, how much of the first row in view is left, and
 * how many rows in view stand over the line, from the first (0 or more) or from the last (below 0),
 * and how many rows of the owner's stand between it and the row it names.
 */
const LANDS = {
  "far above the view": { up: READS_ABOVE_PX, over: 0, further: 4 },
  "right above the first row in view": { up: READS_ABOVE_PX, over: 0 },
  "right above a first row with little left in view": { up: READS_ABOVE_PX, left: 30, over: 0 },
  "above the last row at the live end": { up: 0, over: -1 },
  // The owner's message is the row right after the line, and the reply after it takes the name.
  "above the owner's last message at the live end": { up: 0, over: -2, nameless: 1 },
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
async function place(page, { up, left, over, further = 0, owner = false }) {
  const log = await page.locator('[role="log"]').boundingBox();
  await page.mouse.move(log.x + log.width / 2, log.y + log.height / 3);
  if (up > 0) await page.mouse.wheel(0, -up);
  await settle(page);
  if (left !== undefined) {
    await page.mouse.wheel(0, Math.round((await inView(page))[0].left - left));
    await settle(page);
  }
  // The harness's owner writes every other row, from the first.
  const [first] = await inView(page);
  if (owner && first.index % 2 === 1) {
    await page.mouse.wheel(0, Math.ceil(first.left));
    await settle(page);
  }
  const seen = await inView(page);
  if (owner) assert.equal(seen[0].index % 2, 0, "the first row in view is the owner's message");
  return seen.at(over).index - further - 0.5;
}

/**
 * Brings the line in `at` and holds every motion it starts at each of `HELD_AT`. Answers how far the
 * rows that were in view over and under the line have moved at each, and how many rows name the
 * agent that was there before.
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

/** Asserts that the rows over the line rose together at each moment, and those under it stayed. */
function roseOnce(told, held, motion, nameless = 0) {
  for (const { over, under } of held) {
    // What stands between the line and the row it names rises by the name alone.
    const between = under.slice(0, nameless);
    const at = { over, under: under.slice(nameless) };
    const [rise] = over;
    assert.ok(
      between.every((by) => by <= DOWN_TOLERANCE && by >= rise - DOWN_TOLERANCE),
      `${told}: a row between moved another way`,
    );
    assert.ok(at.under.length > 0 && at.over.length > 0, `${told}: no row on a side to judge`);
    assert.ok(allBy(at.under, 0), `${told}: a row that should stay moved`);
    assert.ok(allBy(at.over, at.over[0]), `${told}: the rows moved on different clocks`);
  }
  const [start, , half, end] = held.map((at) => -at.over[0]);
  assert.ok(end > LEAST_MOVE_PX, `${told}: the rows moved too little to judge`);
  if (!motion) {
    assert.ok(Math.abs(end - start) <= DOWN_TOLERANCE, `${told}: the rows moved with motion`);
    return;
  }
  assert.ok(start <= DOWN_TOLERANCE, `${told}: the rows moved before the line opened`);
  assert.ok(half > DOWN_TOLERANCE && half < end - DOWN_TOLERANCE, `${told}: no opening halfway`);
}

/** Where a line lands between the rows in view: with little left of the first of them, and among them. */
const WAITS_AT = {
  "among the rows in view": { up: READS_ABOVE_PX, over: 2 },
  "right under the last of the first row in view": { up: READS_ABOVE_PX, left: 10, over: 1 },
  // Its own place is above the view, and the reply it names in it.
  "over the owner's message the view begins with": { up: READS_ABOVE_PX, over: 0, owner: true },
  // Its place leaves the view under the reply card, as the reader scrolls up.
  "low in view, where the live end shows it too": { up: READS_LOW_PX, over: 5, leavesBy: -300 },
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
 * Has the page follow the last row in each frame it paints with the late line in the list, and keep
 * the furthest it moves as `__lastMoved`, which is not a number until such a frame.
 */
const followLast = (page) =>
  page.evaluate(
    ([rows, name]) => {
      globalThis.__lastMoved = Number.NaN;
      const stood = [];
      const painted = new MessageChannel();
      painted.port1.onmessage = () => {
        const mounted = [...document.querySelectorAll(rows)];
        if (!mounted.some((row) => row.textContent.includes(name))) return;
        const last = mounted.reduce((one, other) =>
          Number(one.dataset.index) > Number(other.dataset.index) ? one : other,
        );
        stood.push(last.getBoundingClientRect().bottom);
        globalThis.__lastMoved = Math.max(...stood) - Math.min(...stood);
      };
      const follow = () => {
        painted.port2.postMessage(null);
        requestAnimationFrame(follow);
      };
      requestAnimationFrame(follow);
    },
    [ROWS, LATE_AGENT],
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
      `a second agent's late line ${where} waits, and goes in ${when}, in ${theme}`,
      async (page) => {
        await open(page);
        await page.evaluate(() => globalThis.__mainArea.nameAgents());
        await settle(page);
        const at = await place(page, lands);
        await page.evaluate((joinsAt) => globalThis.__mainArea.join(joinsAt, true), at);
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

/** Each check of a late line by its name; `open` shows a conversation at rest at its end. */
export const lateLineChecks = (theme, open) => [
  ...waitingLineChecks(theme, open),
  ...["with motion", "with Reduce Motion"].flatMap((how) =>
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
        roseOnce(told, held, motion, lands.nameless);
      },
    ]),
  ),
];
