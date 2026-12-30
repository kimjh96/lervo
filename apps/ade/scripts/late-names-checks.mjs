// The checks of the names that come to a conversation which already shows, run by
// `check-main-area.mjs`. A conversation waits for the names of who speaks in it, until the last try
// for the project's agents failed. Its rows then show without speaker lines, and a later list that
// answers names every speaker. Those lines took their whole height in one frame, under a person who
// reads (pli_943f646f).
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { AGENTS, lane, LANDED_MS, SCROLLED_MS } from "./opening-still-checks.mjs";

const ROWS = 40;
/** Where the reader stands as the names come, in px above the end. */
const STANDS = [0, 120, 600];
/** How far off that place the scroll may rest, in px: it rests on whole pixels. */
const PLACED_PX = 1;
/** Where in its opening each line is held, as parts of the opening's time. */
const HELD_AT = [0, 0.5, 1];
/** The frames within which the lines have mounted. */
const MOUNT_FRAMES = 5;
/** How far a row in view may stand from its place while no line has opened yet, in px. */
const STILL_PX = 1;
/** The fewest rows and new lines in view that make a scene worth judging. */
const LEAST_ROWS = 4;
const LEAST_LINES = 2;

/**
 * Opens a room whose list of agents failed, stands the reader `up` px above the end, and names the
 * speakers. Answers, for each part of the opening, how far the edges of the rows in view stand from
 * where they were, the most and the least, and how much taller those rows are together, and how many
 * of them gained a speaker line.
 */
const nameLate = (page, theme, up) =>
  page.evaluate(
    async ([mode, lanes, above, limits]) => {
      const driver = globalThis.__mainArea;
      const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const log = () => document.querySelector('[role="log"]');
      const fromEnd = () => log().scrollHeight - log().clientHeight - log().scrollTop;
      driver.open(mode);
      driver.awaitNames();
      driver.bringLanes(lanes);
      driver.failNames();
      await pause(limits.landed);
      const end = fromEnd();
      if (above > 0) {
        log().scrollBy(0, -above);
        await pause(limits.scrolled);
      }
      if (Math.abs(fromEnd() - end - above) > limits.placed)
        throw new Error(`the reader stands ${fromEnd() - end} px above the end`);
      const view = log().getBoundingClientRect();
      const seen = [...log().querySelectorAll("[data-index]")].flatMap((row) => {
        const { top, bottom, height } = row.getBoundingClientRect();
        const names = row.textContent.split("Agent ").length;
        return bottom > view.top && top < view.bottom ? [{ row, top, bottom, height, names }] : [];
      });
      driver.nameLanes(lanes.length);
      const moves = new Set();
      const holdAt = (part) => {
        for (const move of log().getAnimations({ subtree: true })) moves.add(move);
        for (const move of moves) {
          move.pause();
          move.currentTime = move.effect.getComputedTiming().endTime * part;
        }
      };
      for (let count = 0; count < limits.frames; count += 1) {
        await frame();
        holdAt(0);
      }
      const held = [];
      for (const part of limits.parts) {
        holdAt(part);
        await frame();
        await frame();
        const now = seen.map(({ row }) => row.getBoundingClientRect());
        const went = now.flatMap((box, at) => [
          Math.abs(box.top - seen[at].top),
          Math.abs(box.bottom - seen[at].bottom),
        ]);
        held.push({
          part,
          most: Math.max(...went),
          least: Math.min(...went),
          grew: now.reduce((sum, box, at) => sum + box.height - seen[at].height, 0),
        });
      }
      const named = seen.filter(
        ({ row, names }) => row.textContent.split("Agent ").length > names,
      ).length;
      return { rows: seen.length, stayed: seen.every(({ row }) => row.isConnected), named, held };
    },
    [
      theme,
      Array.from({ length: AGENTS }, (_, agent) => lane(agent, ROWS)),
      up,
      {
        landed: LANDED_MS,
        scrolled: SCROLLED_MS,
        placed: PLACED_PX,
        frames: MOUNT_FRAMES,
        parts: HELD_AT,
      },
    ],
  );

export const lateNamesChecks = (theme) =>
  STANDS.map((up) => [
    `names that come after their list failed open their lines, ${up} px above the end, in ${theme}`,
    async (page) => {
      const { rows, stayed, named, held } = await nameLate(page, theme, up);
      const told = `${theme}: ${JSON.stringify({ rows, stayed, named, held })}`;
      assert.ok(rows >= LEAST_ROWS && stayed, `${told}: too few rows in view to judge`);
      assert.ok(named >= LEAST_LINES, `${told}: too few speaker lines came`);
      const [start, half, end] = held;
      assert.ok(start.most <= STILL_PX, `${told}: a row in view went at once`);
      // The rows around it part, so one edge in view keeps its place: the end's, or the first row's.
      for (const { least } of held) assert.ok(least <= STILL_PX, `${told}: every row in view went`);
      assert.ok(
        half.grew > start.grew && half.grew < end.grew,
        `${told}: the lines were not on their way halfway through`,
      );
    },
  ]);
