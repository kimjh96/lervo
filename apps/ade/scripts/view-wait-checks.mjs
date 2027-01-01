// The checks of a change to a conversation whose rows are still read (ADE motion, "Changing views";
// `check-main-area.mjs` runs them). The old conversation once faded from the press on, while the new
// one showed only once its rows were read, at whatever opacity its view had reached by then. With the
// rows 150 ms late the main area fell to 7 to 41% of a conversation and came back in one frame
// (pli_170b7875). `check-views.mjs` seeks the crossing itself; here the rows come on the page's own
// clock, and every frame is read. A frame's two opacities come from one clock, so a slow machine
// reads the same sum as a fast one.
/* global document -- handed to the page */
import assert from "node:assert/strict";

import { ENDED, show } from "./main-area-page.mjs";
import {
  followChanges,
  HELD_UP_MS,
  holdUp,
  renderAtOnce,
  renderLate,
} from "./view-change-film.mjs";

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
/** Those changes, each with its rows at once, and the one that stays. */
const CHANGED_OFTEN = [
  ...Array.from({ length: OFTEN }, () => ({ readyMs: 10, nextMs: OFTEN_MS })),
  { readyMs: 10 },
];
/** How long a change waits before its words name it (`motion.waitMs`). */
const WAIT_MS = 300;
/** A frame's time, and how far frames may fall behind in all before a page counts as held up. */
const FRAME_MS = 17;
const ON_TIME_MS = 20;
/**
 * How much of the words shows as the rows come past the wait: as the old conversation still leaves,
 * and once the words stand alone. A time from the press would not do: 50 ms after the words' own, a
 * busy machine had painted none of them yet.
 */
const WORDS_SHOWN = [0.15, 0.6, 0.99];
/** The words come at 300 ms from the first press; counted from the last of three they would at 500. */
const NAMED_BY_MS = 480;
/** How far the header and the reply card may stand from the rows as all of them come. */
const APART = 0.02;
/** Picked again as the words leave, and slow again: by when its words come, two copies stand. */
const AGAIN_AS_WORDS_LEAVE = [{ readyMs: 700, nextMs: 760 }, { readyMs: 600 }];
/** A change no rows ever follow, before the one that stays. */
const PASSED_MS = 100;

function assertWhole(sum, scene) {
  assert.ok(
    sum >= LEAST && sum <= MOST,
    `${scene} the main area shows ${sum.toFixed(2)} of a view`,
  );
}

/** Every frame shows one whole screen: a conversation, the words, or those that cross. */
function assertOneScreen(frames, scene) {
  for (const { at, old, words, now } of frames)
    assertWhole(
      old + words + now,
      `${scene}: at ${at} ms, with the old one at ${old.toFixed(2)}, the words at ${words.toFixed(2)}, and the new one at ${now.toFixed(2)},`,
    );
  assert.ok(frames.at(-1).now > 0.99, `${scene}: the new one ends at ${frames.at(-1).now}`);
}

/**
 * The same for rows that come before the wait is over: the old conversation crosses into the new one
 * and no words show. Only a page that was held up names the wait, since its rows then show past it.
 */
function assertCrossesUnnamed(frames, scene) {
  assertOneScreen(frames, scene);
  const named = frames.findIndex(({ words }) => words > 0);
  if (named === -1) return;
  const before = frames.slice(0, named + 1);
  const behind = before.reduce(
    (sum, { at }, each) => sum + Math.max(0, at - (before[each - 1]?.at ?? 0) - FRAME_MS),
    0,
  );
  assert.ok(
    frames[named].at >= WAIT_MS && behind > ON_TIME_MS,
    `${scene}: the wait was named at ${frames[named].at} ms, with frames ${behind} ms behind`,
  );
}

/** The next conversation comes before the wait is named: the old one stands until then. */
const standsUntilReady = (theme) => [
  [
    `a conversation left stands until the next one has its rows, and the two cross, in ${theme}`,
    async (page) => {
      for (const readyMs of READY_MS) {
        await show(page, ENDED, theme);
        const frames = await followChanges(page, theme, [{ readyMs }]);
        assertCrossesUnnamed(frames, `${theme}, rows after ${readyMs} ms`);
      }
    },
  ],
  [
    `a conversation passed over before it had rows never shows, nor empties the main area, in ${theme}`,
    async (page) => {
      await show(page, ENDED, theme);
      const frames = await followChanges(page, theme, [{ nextMs: PASSED_MS }, { readyMs: 60 }]);
      assertCrossesUnnamed(frames, `${theme}, passed over`);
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
        assertCrossesUnnamed(frames, `${theme}, changed with ${nextBelow} left of the one before`);
      }
      await show(page, ENDED, theme);
      const frames = await followChanges(page, theme, CHANGED_OFTEN);
      assertCrossesUnnamed(frames, `${theme}, changed ${OFTEN} times ${OFTEN_MS} ms apart`);
    },
  ],
  [
    `conversations changed in a row on a page held up again and again never empty the main area, in ${theme}`,
    async (page) => {
      await show(page, ENDED, theme);
      await holdUp(page, OFTEN * OFTEN_MS);
      const frames = await followChanges(page, theme, CHANGED_OFTEN);
      assertOneScreen(frames, `${theme}, held up ${HELD_UP_MS} ms at a time`);
      assert.ok(
        frames.some(({ words }) => words > 0.99),
        `${theme}: the page was not held up past the wait, so nothing was checked`,
      );
    },
  ],
  [
    `no control of a conversation that waits is reached by a click, a key, or Tab, in ${theme}`,
    async (page) => {
      await show(page, ENDED, theme);
      const places = await page.evaluate(() =>
        ['[data-glass="card"]', "textarea", '[role="log"]'].map((part) => {
          const box = document.querySelector(`main ${part}`).getBoundingClientRect();
          return { part, x: box.x + box.width / 2, y: box.y + box.height / 2 };
        }),
      );
      await page.evaluate((mode) => globalThis.__mainArea.change("next", mode), theme);
      const reached = () =>
        page.evaluate((places) => {
          const view = (element) => element?.closest("[data-views] > *") ?? null;
          const waits = document.querySelector("[data-waits]");
          const field = waits?.querySelector("textarea");
          field?.focus();
          return {
            waits: waits !== null,
            clicked: places
              .filter(({ x, y }) => view(document.elementFromPoint(x, y))?.matches("[data-waits]"))
              .map(({ part }) => part),
            focused: waits !== null && waits.contains(document.activeElement),
          };
        }, places);
      const during = await reached();
      assert.ok(during.waits, `${theme}: the next conversation did not wait`);
      assert.deepEqual(during.clicked, [], `${theme}: a click reaches the view that waits`);
      assert.ok(!during.focused, `${theme}: a control nobody sees takes the keyboard`);
      for (let press = 0; press < 6; press += 1) {
        await page.keyboard.press("Alt+Tab");
        const inside = await page.evaluate(
          () => document.querySelector("[data-waits]")?.contains(document.activeElement) ?? null,
        );
        assert.equal(inside, false, `${theme}: Tab ${press + 1} reaches a control nobody sees`);
      }
    },
  ],
];

/** The next conversation comes later than that, or fails: the words show in between. */
const namesTheWait = (theme) => [
  [
    `past the wait the words alone show, and the whole conversation comes as they leave, in ${theme}`,
    async (page) => {
      for (const readyWords of WORDS_SHOWN) {
        await show(page, ENDED, theme);
        const frames = await followChanges(page, theme, [{ readyWords }]);
        assert.ok(
          frames.some(({ ready, words }) => !ready && words >= readyWords),
          `${theme}: the words that name the wait never showed by ${readyWords}`,
        );
        assertOneScreen(frames, `${theme}, rows with the words at ${readyWords}`);
        for (const { at, now, parts } of frames)
          for (const part of parts)
            assert.ok(
              Math.abs(part - now) <= APART,
              `${theme}, rows with the words at ${readyWords}: at ${at} ms the header and the card show ${parts.map((value) => value.toFixed(2)).join(" and ")}, the rows ${now.toFixed(2)}`,
            );
      }
    },
  ],
  [
    `a conversation picked during the wait goes on with it, in ${theme}`,
    async (page) => {
      await show(page, ENDED, theme);
      // Picked before the words show, the wait still counts from the first press.
      const quick = await followChanges(page, theme, [
        { nextMs: 100 },
        { nextMs: 100 },
        { readyMs: 500 },
      ]);
      assertOneScreen(quick, `${theme}, picked before the words`);
      const named = quick.find(({ words }) => words > 0);
      assert.ok(
        named !== undefined && named.step === 2 && !named.ready && named.at < NAMED_BY_MS,
        `${theme}: the wait was named at ${named?.at} ms, counted from a later pick`,
      );
      await show(page, ENDED, theme);
      const still = await followChanges(page, theme, [{ nextMs: 700 }, { readyMs: 200 }]);
      assertOneScreen(still, `${theme}, picked under the words`);
      const under = still.filter(({ step, ready }) => step === 1 && !ready);
      assert.ok(
        under.length > 0 && under.every(({ words }) => words > 0.99),
        `${theme}: the words moved as another conversation was picked under them`,
      );
    },
  ],
  [
    `a slow conversation picked as the words leave has them come in as the others go, in ${theme}`,
    async (page) => {
      await show(page, ENDED, theme);
      await renderLate(page);
      try {
        const frames = await followChanges(page, theme, AGAIN_AS_WORDS_LEAVE);
        assertOneScreen(frames, `${theme}, picked as the words leave`);
        assert.ok(
          frames.some(({ step, words }) => step === 1 && words > 0.99),
          `${theme}: the second wait was never named`,
        );
      } finally {
        await renderAtOnce(page);
      }
    },
  ],
  [
    `an open that fails ends the wait before and after it is named, in ${theme}`,
    async (page) => {
      for (const readyMs of [100, 800]) {
        await show(page, ENDED, theme);
        const frames = await followChanges(page, theme, [{ readyMs, fails: true }]);
        const last = frames.at(-1);
        const scene = `${theme}, failed after ${readyMs} ms`;
        assert.ok(last.old === 0 && last.words === 0, `${scene}: what stood before stays`);
        assert.ok(
          last.parts.every((part) => part > 0.99),
          `${scene}: the header and the card end at ${last.parts.join(" and ")}`,
        );
        for (const { at, old, words, parts } of frames)
          assertWhole(old + words + parts[0], `${scene}: at ${at} ms`);
        const failure = await page.evaluate(
          () => document.querySelector("main [data-glass]:not([inert] *)")?.textContent ?? "",
        );
        assert.match(failure, /request_timeout/u, `${scene}: the failure does not show`);
      }
    },
  ],
  [
    `with Reduce Motion each of the three screens replaces the one before in a frame, in ${theme}`,
    async (page) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await show(page, ENDED, theme);
      const frames = await followChanges(page, theme, [{ readyMs: 800 }]);
      for (const { at, old, words, now } of frames)
        assert.deepEqual(
          [old, words, now].filter((part) => part !== 0),
          [1],
          `${theme}: at ${at} ms the three screens show ${old}, ${words}, and ${now}`,
        );
      assert.ok(
        frames.some(({ words }) => words === 1),
        `${theme}: the wait was never named`,
      );
    },
  ],
];

/** The checks of a conversation changed to before its rows are read, in `theme`. */
export const viewWaitChecks = (theme) => [...standsUntilReady(theme), ...namesTheWait(theme)];
