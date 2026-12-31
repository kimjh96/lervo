// How the scenes of a second agent's line stand the reader, bring the line in, and follow the rows
// around it, on the main area harness: `late-line-checks.mjs` for one that comes live, and
// `page-line-checks.mjs` for one a page brings.
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { DOWN_TOLERANCE, ROWS } from "./live-end-arrivals.mjs";
import { settle } from "./page-settle.mjs";

/** Where in its motion the line is held, as parts of the motion's time. */
const HELD_AT = [0, 0.25, 0.5, 1];
/** How far above the end a reader stands, in px. */
export const READS_ABOVE_PX = 600;
/** The agent whose rows were there, and the one whose line comes, as the harness names them. */
const EARLIER_AGENT = "Ada";
export const LATE_AGENT = "Ben";

/** The rows in view, first to last: each one's index, and how much of it lies under the view's top. */
const inView = (page) =>
  page.evaluate((rows) => {
    const view = document.querySelector('[role="log"]').getBoundingClientRect();
    return [...document.querySelectorAll(rows)]
      .map((row) => ({
        index: Number(row.dataset.index),
        box: row.getBoundingClientRect(),
      }))
      .filter(({ box }) => box.bottom > view.top + 1 && box.top < view.bottom)
      .sort((one, other) => one.index - other.index)
      .map(({ index, box }) => ({ index, left: box.bottom - view.top }));
  }, ROWS);

/** Takes the reader where `lands` says, and answers where the line stands in the conversation. */
export async function place(page, { up, left, over, further = 0, owner = false }) {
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
export const holdLate = (page, at, live) =>
  page.evaluate(
    async ([rows, parts, joinsAt, comesLive, name]) => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const log = document.querySelector('[role="log"]');
      const view = log.getBoundingClientRect();
      // A row's words end with it, while its name opens at its top.
      const endOf = (row) => row.getBoundingClientRect().bottom;
      const seen = [...document.querySelectorAll(rows)]
        .filter((row) => endOf(row) > view.top + 1 && row.getBoundingClientRect().top < view.bottom)
        .map((row) => ({
          row,
          over: Number(row.dataset.index) < joinsAt,
          stood: endOf(row),
        }));
      const long = log.scrollHeight;
      globalThis.__mainArea.join(joinsAt, comesLive);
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
    [ROWS, HELD_AT, at, live, EARLIER_AGENT],
  );

/** Whether each of `moved` is `px`, as far as whole pixels of a scroll tell. */
export const allBy = (moved, px) => moved.every((by) => Math.abs(by - px) <= DOWN_TOLERANCE);

/**
 * Has the page follow the last row in each frame it paints with the late line in the list, and keep
 * the furthest it moves as `__lastMoved`, which is not a number until such a frame. A line goes in
 * once the list takes the reader to be at the end, a few px early. What their last scroll before the
 * line left to go is their own scroll and no move of the row: a runner that drew a frame there took
 * it for one of 2.3 px (run 53013596033). It is read before the line is in, so a line that pushes
 * the last row down counts in full.
 */
export const followLast = (page) =>
  page.evaluate(
    ([rows, name]) => {
      globalThis.__lastMoved = Number.NaN;
      const stood = [];
      const log = document.querySelector('[role="log"]');
      const holdsLine = () =>
        [...document.querySelectorAll(rows)].some((row) => row.textContent.includes(name));
      const leftToEnd = () => log.scrollHeight - log.clientHeight - log.scrollTop;
      let yetToScroll = 0;
      // On the way down to the list, so that it is read before the list can let the line in.
      document.addEventListener(
        "scroll",
        ({ target }) => {
          if (target === log && !holdsLine()) yetToScroll = leftToEnd();
        },
        { capture: true, passive: true },
      );
      const painted = new MessageChannel();
      painted.port1.onmessage = () => {
        if (!holdsLine()) return;
        const last = [...document.querySelectorAll(rows)].reduce((one, other) =>
          Number(one.dataset.index) > Number(other.dataset.index) ? one : other,
        );
        const ownScroll = Math.min(leftToEnd(), yetToScroll);
        stood.push(last.getBoundingClientRect().bottom - ownScroll);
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
