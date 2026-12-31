// The checks of a change to a conversation whose rows are still read (ADE motion, "Changing views";
// `check-main-area.mjs` runs them). The old conversation once faded from the press on, while the new
// one showed only once its rows were read, at whatever opacity its view had reached by then. With the
// rows 150 ms late the main area fell to 7 to 41% of a conversation and came back in one frame
// (pli_170b7875). `check-views.mjs` seeks the crossing itself; here the rows come on the page's own
// clock, and every frame is read. A frame's two opacities come from one clock, so a slow machine
// reads the same sum as a fast one.
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { ENDED, show } from "./main-area-page.mjs";

/** When the rows of the new conversation come, in ms from the change: all before the wait's 300. */
const READY_MS = [0, 60, 150, 240];
/** The least of a conversation the main area may show in a frame, of 1. */
const LEAST = 0.9;
/** The most it may show: more, and a conversation that had left stands over the next one again. */
const MOST = 1.05;
/** How much is left of the conversation before when the next change comes: half to almost none. */
const CHANGED_AT = [0.6, 0.3, 0.08];
/** Changes in a row, each as the one before it still crosses. */
const OFTEN = 8;
const OFTEN_MS = 150;
/** The most of itself a conversation may show in its first frame when it comes on its own. */
const FIRST_FRAME = 0.15;
/** Read past the rows' coming for the crossing and what follows it. */
const FOLLOWED_MS = 500;
/** A change no rows ever follow, before the one that stays. */
const PASSED_MS = 100;

/**
 * Makes each change of `steps`, and reads each frame from the first on: how much shows of the copies
 * that stand or leave, and of the conversation itself by its number of rows. A step brings its rows
 * `readyMs` after it, never, or once the copies read below `readyBelow`; the next step follows
 * `nextMs` after it, or once the copies read below `nextBelow`.
 */
const followChanges = (page, theme, steps) =>
  page.evaluate(
    ([mode, steps, count, follows]) =>
      new Promise((done) => {
        const chain = (element) => {
          let opacity = 1;
          for (let box = element; box !== null; box = box.parentElement)
            opacity *= Number(getComputedStyle(box).opacity);
          return opacity;
        };
        const shows = (log) =>
          log.querySelector("[data-index]") !== null &&
          getComputedStyle(log.firstElementChild).visibility !== "hidden"
            ? chain(log)
            : 0;
        const read = () => {
          const views = [...document.querySelector("main [data-views]").children];
          const of = (inert) =>
            views
              .filter((view) => view.hasAttribute("inert") === inert)
              .flatMap((view) => [...view.querySelectorAll('[role="log"]')])
              .reduce((sum, log) => sum + shows(log), 0);
          return { old: of(true), now: of(false) };
        };
        const start = performance.now();
        const frames = [];
        let step = -1;
        let ready = false;
        let ended = null;
        const bring = () => {
          globalThis.__mainArea.deliver(count + step);
          ready = true;
          if (step === steps.length - 1) ended = performance.now();
        };
        const next = () => {
          step += 1;
          ready = false;
          const { readyMs, nextMs } = steps[step];
          globalThis.__mainArea.change(`view ${step}`, mode);
          if (readyMs !== undefined) setTimeout(bring, readyMs);
          if (nextMs !== undefined) setTimeout(next, nextMs);
        };
        const frame = () => {
          const shown = read();
          frames.push({ at: Math.round(performance.now() - start), step, ready, ...shown });
          const { readyBelow, nextBelow } = steps[step];
          if (!ready && readyBelow !== undefined && shown.old < readyBelow) bring();
          else if (nextBelow !== undefined && shown.old < nextBelow) next();
          if (ended !== null && performance.now() - ended > follows) done(frames);
          else requestAnimationFrame(frame);
        };
        next();
        requestAnimationFrame(frame);
      }),
    [theme, steps, ENDED, FOLLOWED_MS],
  );

/** Every frame shows one whole conversation: the old one, the new one, or the two as they cross. */
function assertAddsUpToOne(frames, scene) {
  const least = frames.reduce((a, b) => (a.old + a.now <= b.old + b.now ? a : b));
  assert.ok(
    least.old + least.now >= LEAST,
    `${scene}: at ${least.at} ms the main area shows ${(least.old + least.now).toFixed(2)} of a conversation, the old one ${least.old.toFixed(2)} and the new one ${least.now.toFixed(2)}`,
  );
  const most = frames.reduce((a, b) => (a.old + a.now >= b.old + b.now ? a : b));
  assert.ok(
    most.old + most.now <= MOST,
    `${scene}: at ${most.at} ms the main area shows ${(most.old + most.now).toFixed(2)} of a conversation, the ones left ${most.old.toFixed(2)} and the new one ${most.now.toFixed(2)}`,
  );
  assert.ok(
    frames.at(-1).now > 0.99,
    `${scene}: the new conversation ends at ${frames.at(-1).now}`,
  );
}

/** The checks of a conversation changed to before its rows are read, in `theme`. */
export const viewWaitChecks = (theme) => [
  [
    `a conversation left stands until the next one has its rows, and the two cross, in ${theme}`,
    async (page) => {
      for (const readyMs of READY_MS) {
        await show(page, ENDED, theme);
        const frames = await followChanges(page, theme, [{ readyMs }]);
        assertAddsUpToOne(frames, `${theme}, rows after ${readyMs} ms`);
      }
    },
  ],
  [
    `a conversation passed over before it had rows never shows, nor empties the main area, in ${theme}`,
    async (page) => {
      await show(page, ENDED, theme);
      const frames = await followChanges(page, theme, [{ nextMs: PASSED_MS }, { readyMs: 60 }]);
      assertAddsUpToOne(frames, `${theme}, passed over`);
    },
  ],
  [
    `a conversation left as it came in stands where it was until the next one has its rows, in ${theme}`,
    async (page) => {
      for (const nextBelow of CHANGED_AT) {
        await show(page, ENDED, theme);
        const frames = await followChanges(page, theme, [
          { readyMs: 0, nextBelow },
          { readyMs: 120 },
        ]);
        assert.ok(
          frames.some(({ step, now }) => step === 0 && now > 0.1 && now < 0.99),
          `${theme}: the first change was never seen on its way`,
        );
        assertAddsUpToOne(frames, `${theme}, changed with ${nextBelow} left of the one before`);
      }
      await show(page, ENDED, theme);
      const often = Array.from({ length: OFTEN }, () => ({ readyMs: 10, nextMs: OFTEN_MS }));
      const frames = await followChanges(page, theme, [...often, { readyMs: 10 }]);
      assertAddsUpToOne(frames, `${theme}, changed ${OFTEN} times ${OFTEN_MS} ms apart`);
    },
  ],
  [
    `a click during the wait reaches neither conversation, and the keyboard is the next one's, in ${theme}`,
    async (page) => {
      await show(page, ENDED, theme);
      const places = await page.evaluate(() =>
        ['[data-glass="card"]', "textarea", '[role="log"]'].map((part) => {
          const box = document.querySelector(`main ${part}`).getBoundingClientRect();
          return { part, x: box.x + box.width / 2, y: box.y + box.height / 2 };
        }),
      );
      const read = await page.evaluate(
        ([mode, places]) => {
          globalThis.__mainArea.change("next", mode);
          const view = (element) => element?.closest("[data-views] > *") ?? null;
          const waits = document.querySelector("[data-waits]");
          waits?.querySelector("textarea").focus();
          return {
            waits: waits !== null,
            reached: places
              .filter(({ x, y }) => view(document.elementFromPoint(x, y)) !== null)
              .map(({ part }) => part),
            keyboard: waits !== null && view(document.activeElement) === waits,
          };
        },
        [theme, places],
      );
      assert.ok(read.waits, `${theme}: the next conversation did not wait`);
      assert.deepEqual(read.reached, [], `${theme}: a click reaches a view during the wait`);
      assert.ok(read.keyboard, `${theme}: the next conversation's field takes no typing`);
    },
  ],
  [
    `a conversation read past the wait comes in on its own from nothing, in ${theme}`,
    async (page) => {
      await show(page, ENDED, theme);
      const frames = await followChanges(page, theme, [{ readyBelow: 0.7 }]);
      const waited = frames.filter(({ ready }) => !ready);
      assert.ok(
        waited[0].old > 0.99 && waited.at(-1).old < 0.7,
        `${theme}: the old conversation did not leave once the wait was over`,
      );
      const first = frames.find(({ now }) => now > 0);
      assert.ok(first !== undefined, `${theme}: the new conversation never showed`);
      assert.ok(
        first.now <= FIRST_FRAME,
        `${theme}: the new conversation shows ${first.now.toFixed(2)} of itself in its first frame`,
      );
      assert.ok(
        frames.at(-1).now > 0.99,
        `${theme}: the new conversation ends at ${frames.at(-1).now}`,
      );
    },
  ],
];
