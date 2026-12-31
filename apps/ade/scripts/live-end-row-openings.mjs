// How one row opens at the live end of the main area harness: a tool line, a reply, a message, a
// reply that began without words, and one that a starting session brings, each held at set moments of its entrance, and a reply whose row
// grows taller while it opens. The rows before it rise by its height at each moment, so its space
// opens with it. Under a reader who stands above the end a row opens the same way, at the end and
// among the rows in view, and no row above it moves. What a run of arrivals does to those rows is `live-end-arrivals.mjs`'s.
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { DOWN_TOLERANCE, ROWS } from "./live-end-arrivals.mjs";
import { settle } from "./page-settle.mjs";

/** Where in its entrance an arriving row is held, as parts of the entrance's time. */
const HELD_AT = [0, 0.25, 0.5, 1];

/**
 * What brings each row, by what arrives: a provider opens a reply before its first words, and the
 * reply arrives with them (pli_e47fb490). The first words of a session that starts land with the
 * page its attach reads: one took its whole 422 px in one frame (pli_a08152fd).
 */
const ARRIVES = {
  tool: [["arrive", "tool", 10_000]],
  reply: [["arrive", "reply", 10_000]],
  message: [["arrive", "message", 10_000]],
  "reply that began without words": [
    ["arrive", "wordless", 10_000],
    ["grow", 10_000],
  ],
  "reply that comes as its agent's session starts": [["startSession", 10_000]],
};

/**
 * Brings rows to the live end with `calls`, a few frames apart, and holds their entrances at each of
 * `HELD_AT`, so the machine's speed has no part in what is read. Answers whether a row was there
 * before the last call, and for each part how far the newest row there before has risen and how tall
 * the arriving rows stand together.
 */
export const holdArrival = (page, calls) =>
  page.evaluate(
    async ([arriving, rows, parts]) => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const newest = () =>
        [...document.querySelectorAll(rows)].reduce((last, row) =>
          Number(row.dataset.index) > Number(last.dataset.index) ? row : last,
        );
      const before = newest();
      const rested = before.getBoundingClientRect().top;
      const [last, ...earlier] = arriving.toReversed();
      for (const [call, ...given] of earlier.toReversed()) {
        globalThis.__mainArea[call](...given);
        for (let count = 0; count < 3; count += 1) await frame();
      }
      const early = newest() !== before;
      const [call, ...given] = last;
      globalThis.__mainArea[call](...given);
      await globalThis.__until(() => newest() !== before, "the arriving row");
      const arrived = [...document.querySelectorAll(rows)].filter(
        (row) => Number(row.dataset.index) > Number(before.dataset.index),
      );
      const moves = arrived.flatMap((row) => row.getAnimations());
      // A motion waits paused for the frame that first shows it, and one paused before is let run.
      await globalThis.__until(
        () => moves.every(({ startTime }) => startTime !== null),
        "the start of the row's entrance",
      );
      for (const move of moves) move.pause();
      const held = [];
      for (const part of parts) {
        for (const move of moves) move.currentTime = move.effect.getComputedTiming().endTime * part;
        // The list follows a height in the frame that lays it out; the next one has painted it.
        await frame();
        await frame();
        held.push({
          part,
          rose: rested - before.getBoundingClientRect().top,
          height: arrived.reduce((sum, row) => sum + row.getBoundingClientRect().height, 0),
        });
      }
      return { early, moves: moves.length, held };
    },
    [calls, ROWS, HELD_AT],
  );

/** Asserts of what `holdArrival` answered that the arriving rows opened their space as they came. */
export function openedTheirSpace(name, { early, moves, held }) {
  const told = `${name}: ${JSON.stringify(held)}`;
  assert.ok(!early, `${told}: the row was there before it had anything to show`);
  assert.ok(moves > 0, `${told}: the row arrived without an entrance`);
  const [start, , half, end] = held;
  assert.ok(end.rose > 20, `${told}: the arrival raised the rows too little to judge`);
  assert.ok(start.rose <= DOWN_TOLERANCE, `${told}: the rows rose before the row opened`);
  assert.ok(
    half.rose > DOWN_TOLERANCE && half.rose < end.rose - DOWN_TOLERANCE,
    `${told}: the rows were not on their way halfway through`,
  );
  for (const { rose, height } of held)
    assert.ok(
      Math.abs(rose - height) <= DOWN_TOLERANCE,
      `${told}: the rows rose by another height than the row's`,
    );
}

/** How far above the end a reader stands, in px. */
const READS_ABOVE_PX = 150;
/** Where another agent's items stand in the conversation: far above the view, and in it. */
const JOINS_AT = { above: 30.5, inView: 36.5 };
/**
 * How much of the first row in view is left as an item joins right under it, in px: less than the
 * room above the conversation's first row, within which a page's rows count as above the reader.
 */
const LEFT_PX = 10;

/** Takes the reader up from the end by the wheel. */
async function readAbove(page) {
  const log = await page.locator('[role="log"]').boundingBox();
  await page.mouse.move(log.x + log.width / 2, log.y + log.height / 3);
  await page.mouse.wheel(0, -READS_ABOVE_PX);
  await settle(page);
}

/**
 * Takes the reader down until `LEFT_PX` of the first row in view is left. Answers where an item that
 * joins right under that row stands: one item joined far above, so a row's index is one more than its
 * item's place.
 */
async function leaveLittleOfFirst(page) {
  const { left, index } = await page.evaluate((rows) => {
    const { top } = document.querySelector('[role="log"]').getBoundingClientRect();
    const first = [...document.querySelectorAll(rows)]
      .map((row) => ({ index: Number(row.dataset.index), box: row.getBoundingClientRect() }))
      .filter(({ box }) => box.bottom > top)
      .reduce((one, other) => (other.index < one.index ? other : one));
    return { left: first.box.bottom - top, index: first.index };
  }, ROWS);
  await page.mouse.wheel(0, Math.round(left - LEFT_PX));
  await settle(page);
  return index - 0.5;
}

/**
 * Brings another agent's item in `at` among the rows in view, and holds its entrance at each of `HELD_AT`.
 * Answers for each how tall its row stands, and how far each row that was in view above and below it
 * has moved.
 */
const holdJoin = (page, joinsAt) =>
  page.evaluate(
    async ([rows, parts, at]) => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const topOf = (row) => row.getBoundingClientRect().top;
      const view = document.querySelector('[role="log"]').getBoundingClientRect();
      const there = [...document.querySelectorAll(rows)];
      const seen = there.filter((row) => {
        const box = row.getBoundingClientRect();
        return box.bottom > view.top && box.top < view.bottom;
      });
      const stood = seen.map(topOf);
      const joined = () => [...document.querySelectorAll(rows)].find((row) => !there.includes(row));
      globalThis.__mainArea.join(at, true);
      await globalThis.__until(() => joined() !== undefined, "the joined row");
      const row = joined();
      const moves = row.getAnimations();
      await globalThis.__until(
        () => moves.every(({ startTime }) => startTime !== null),
        "the start of the row's entrance",
      );
      for (const move of moves) move.pause();
      const held = [];
      for (const part of parts) {
        for (const move of moves) move.currentTime = move.effect.getComputedTiming().endTime * part;
        await frame();
        await frame();
        const moved = (before) =>
          seen.flatMap((other, index) =>
            topOf(other) < topOf(row) === before ? [topOf(other) - stood[index]] : [],
          );
        held.push({
          height: row.getBoundingClientRect().height,
          above: moved(true),
          below: moved(false),
        });
      }
      return { moves: moves.length, held };
    },
    [ROWS, HELD_AT, joinsAt],
  );

/** Asserts of what `holdArrival` answered that the rows opened while the one being read stood still. */
function openedUnderTheReader(name, { moves, held }) {
  const told = `${name}: ${JSON.stringify(held)}`;
  assert.ok(moves > 0, `${told}: the row arrived without an entrance`);
  for (const { rose } of held)
    assert.ok(Math.abs(rose) <= DOWN_TOLERANCE, `${told}: the row being read moved`);
  const [start, , half, end] = held.map(({ height }) => height);
  opened(told, [start, half, end]);
}

/** Asserts that a row's height at the start, halfway, and at the end is that of one that opens. */
function opened(told, [start, half, end]) {
  assert.ok(start <= DOWN_TOLERANCE, `${told}: the row took its space before it opened`);
  assert.ok(
    half > DOWN_TOLERANCE && half < end - DOWN_TOLERANCE,
    `${told}: the row was not on its way halfway through`,
  );
  assert.ok(end > 20, `${told}: the row is too short to judge`);
}

/**
 * What makes a reply's row taller while it opens, the least it must add to judge, in px, and what
 * the page needs first.
 */
const TALLER_WHILE_OPENING = {
  // The reply was there from the start of the opening, and grows by 8 sentences.
  "a reply that grows": {
    first: [],
    calls: Array.from({ length: 8 }, () => ["grow", 10_000]),
    least: 40,
  },
  // Another agent's item lands before the reply, whose speaker line then joins the row (pli_f0b04699).
  "a speaker line that joins a reply": {
    first: [["nameAgents"]],
    calls: [["join", 9_999]],
    least: 15,
  },
};

/** One frame of a 60 Hz screen, in ms. */
const FRAME_MS = 1000 / 60;
/**
 * The most of its whole height a row may open by in one frame: the fade easing's steepest frame of
 * `enter` opens 0.13 of it, and growth on the way makes what is left steeper.
 */
const MOST_A_FRAME = 0.25;

/**
 * Brings a reply to the live end, holds its entrance halfway, makes its row taller there with
 * `calls`, and then takes the entrance to its end a frame's time at a time. Answers how tall the row
 * stood before and after the change, at each of those moments, and once the entrance was over, and
 * whether the entrance still ends when it would have.
 */
const tallerWhileOpening = (page, calls) =>
  page.evaluate(
    async ([rows, changes, step]) => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const { arrive } = globalThis.__mainArea;
      const newest = () =>
        [...document.querySelectorAll(rows)].reduce((last, row) =>
          Number(row.dataset.index) > Number(last.dataset.index) ? row : last,
        );
      const last = newest();
      arrive("growing", 10_000);
      await globalThis.__until(() => newest() !== last, "the arriving row");
      const row = newest();
      const moves = row.getAnimations();
      await globalThis.__until(
        () => moves.every(({ startTime }) => startTime !== null),
        "the start of the row's entrance",
      );
      for (const move of moves) move.pause();
      const at = (part) => {
        for (const move of moves) move.currentTime = move.effect.getComputedTiming().endTime * part;
      };
      const height = () => row.getBoundingClientRect().height;
      // What the reply shows is over once its content keeps one height for this many frames.
      const settled = async () => {
        const tall = () => row.scrollHeight;
        for (let still = 0, was = tall(); still < 20; was = tall()) {
          await frame();
          still = tall() === was ? still + 1 : 0;
        }
      };
      at(0.5);
      await settled();
      const before = height();
      const times = () => moves.map(({ currentTime }) => currentTime);
      const were = times();
      for (const [call, ...given] of changes) globalThis.__mainArea[call](...given);
      await settled();
      const grown = height();
      const onTime = times().every((time, at) => time === were[at]);
      // Each of the row's own motions goes on from where it stands, so what the growth moved counts.
      const left = () =>
        Math.max(
          ...moves.map((move) => move.effect.getComputedTiming().endTime - move.currentTime),
        );
      const heights = [grown];
      while (left() > step) {
        for (const move of moves) move.currentTime += step;
        await frame();
        heights.push(height());
      }
      for (const move of moves) move.finish();
      await frame();
      await frame();
      return { moves: moves.length, onTime, before, grown, heights, after: height() };
    },
    [ROWS, calls, FRAME_MS],
  );

/** Each check of a row's opening by its name; `open` shows a conversation at rest at its end. */
export const rowOpeningChecks = (theme, open) => [
  ...Object.entries(ARRIVES).map(([kind, calls]) => [
    `a ${kind} that arrives at the live end opens its space as it fades in, in ${theme}`,
    async (page) => {
      await open(page);
      openedTheirSpace(`${theme}, ${kind}`, await holdArrival(page, calls));
    },
  ]),
  ...["tool", "reply"].map((kind) => [
    `a ${kind} that arrives under a reader above the live end opens its space and moves no row, in ${theme}`,
    async (page) => {
      await open(page);
      await readAbove(page);
      openedUnderTheReader(`${theme}, ${kind}`, await holdArrival(page, ARRIVES[kind]));
    },
  ]),
  [
    `a second agent's first words under a reader above the live end open their space and move no row, in ${theme}`,
    async (page) => {
      await open(page);
      await page.evaluate(() => globalThis.__mainArea.nameAgents());
      await settle(page);
      await readAbove(page);
      // Every row said before took its speaker's name as they came, and the rows being read went
      // 102 to 136 px down (Orin, pli_5dccd96e).
      openedUnderTheReader(theme, await holdArrival(page, [["join", 10_000, true]]));
    },
  ],
  ...Object.entries({
    "among the rows in view": () => JOINS_AT.inView,
    "right under the last of the first row in view": leaveLittleOfFirst,
  }).map(([where, place]) => [
    `another agent's item that joins ${where} opens its space under a reader above the live end, in ${theme}`,
    async (page) => {
      await open(page);
      // Another agent spoke above, so names began there and the item brings none to other rows.
      await page.evaluate((at) => {
        globalThis.__mainArea.nameAgents();
        globalThis.__mainArea.join(at);
      }, JOINS_AT.above);
      await settle(page);
      await readAbove(page);
      const { moves, held } = await holdJoin(page, await place(page));
      const told = `${theme}: ${JSON.stringify(held)}`;
      assert.ok(moves > 0, `${told}: the row arrived without an entrance`);
      const [start, , half, end] = held.map(({ height }) => height);
      opened(told, [start, half, end]);
      for (const { height, above, below } of held) {
        assert.ok(above.length > 0 && below.length > 0, `${told}: no row on each side to judge`);
        assert.ok(
          above.every((px) => Math.abs(px) <= DOWN_TOLERANCE),
          `${told}: a row above it moved`,
        );
        assert.ok(
          below.every((px) => Math.abs(px - height) <= DOWN_TOLERANCE),
          `${told}: a row below it moved by another height than the row's`,
        );
      }
    },
  ]),
  ...Object.entries(TALLER_WHILE_OPENING).map(([what, { first, calls, least }]) => [
    `${what} while its row opens takes the opening on, without a step, in ${theme}`,
    async (page) => {
      await open(page);
      await page.evaluate((named) => {
        for (const [call, ...given] of named) globalThis.__mainArea[call](...given);
      }, first);
      await settle(page);
      const { moves, onTime, before, grown, heights, after } = await tallerWhileOpening(
        page,
        calls,
      );
      const told = `${theme}: ${JSON.stringify({ before, grown, heights, after })}`;
      assert.ok(moves > 0, `${told}: the row arrived without an entrance`);
      assert.ok(onTime, `${told}: the growth put off the end of the opening`);
      assert.ok(after - before > least, `${told}: the row grew too little to judge`);
      assert.ok(
        Math.abs(grown - before) <= DOWN_TOLERANCE,
        `${told}: the growth showed at once, in one step`,
      );
      const steps = [...heights, after].slice(1).map((height, at) => height - heights[at]);
      assert.ok(
        Math.max(...steps) <= after * MOST_A_FRAME,
        `${told}: the row opened by ${Math.max(...steps).toFixed(1)} px in one frame`,
      );
      assert.ok(Math.min(...steps) >= -DOWN_TOLERANCE, `${told}: the row closed as it opened`);
    },
  ]),
];
