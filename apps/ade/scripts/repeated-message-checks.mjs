// A message its agent sends again word for word, which `check-live-end.mjs` runs (ADE motion,
// "Space"). The later copy stays and the earlier one gives its space back, the room above it
// included: the room went in one frame while the words closed over `leave`, so every row over it
// came down 20 px at once (pli_d0b582e0). The moves are held at set times, so a slow runner reads
// what a fast one does.
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** How many messages the conversation holds: past the view. */
const LONG = 60;
/** What the page takes to open, and for a message to have arrived, and the longest it is waited for, in ms. */
const SETTLED_MS = 1_200;
const GIVEN_UP_MS = 5_000;
/** How far a height may stand from where it should, in px. */
const SAME_PX = 0.5;
/** Halfway through the move, the message is neither whole nor gone. */
const PART_WAY = { least: 0.2, most: 0.8 };

/** The height of a message before its copy comes, and as the move that closes it starts, is halfway, and is over. */
const closing = (page, theme) =>
  page.evaluate(
    async ([mode, count, settled, patience]) => {
      const pause = (ms) => new Promise((done) => setTimeout(done, ms));
      const frame = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
      const { changeToTold, tell } = globalThis.__mainArea;
      changeToTold("repeated", mode, count);
      await pause(settled);
      tell("repeated", count, "row", 1);
      await pause(settled);
      const first = [...document.querySelectorAll('main [role="log"] [data-index]')].at(-1);
      const height = () => first.getBoundingClientRect().height;
      const heights = [height()];
      tell("repeated", count, "again", 2);
      const moves = () => first.getAnimations({ subtree: true });
      const start = performance.now();
      while (moves().length === 0) {
        if (performance.now() - start > patience) return null;
        await frame();
      }
      const running = moves();
      for (const at of [0, 0.5]) {
        for (const each of running) {
          each.pause();
          each.currentTime = at * each.effect.getComputedTiming().endTime;
        }
        await frame();
        heights.push(height());
      }
      for (const each of running) each.finish();
      await frame();
      await frame();
      return [...heights, first.isConnected ? height() : 0];
    },
    [theme, LONG, SETTLED_MS, GIVEN_UP_MS],
  );

export const repeatedMessageChecks = (theme) => [
  [
    `a message said again closes with the room above it, in ${theme}`,
    async (page) => {
      const heights = await closing(page, theme);
      assert.ok(heights !== null, `${theme}: the earlier message never closed`);
      const [whole, starts, halfway, over] = heights;
      assert.ok(
        Math.abs(starts - whole) <= SAME_PX,
        `${theme}: it was ${starts.toFixed(1)} of ${whole.toFixed(1)} px as it began to close`,
      );
      const part = halfway / whole;
      assert.ok(
        part > PART_WAY.least && part < PART_WAY.most,
        `${theme}: halfway, it was ${halfway.toFixed(1)} of ${whole.toFixed(1)} px`,
      );
      assert.ok(over <= SAME_PX, `${theme}: it kept ${over.toFixed(1)} px`);
    },
  ],
];
