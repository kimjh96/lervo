// The check that a conversation cut off as the window opens leaves from what it showed (ADE motion,
// rules 1 and 3; `check-main-area.mjs` runs it). The first view's glass arrives by its own opacity and
// leaves by its tint and its blur, as every other glass does. A leaving that started only from the
// values it moves itself dropped that opacity, so the reply card's glass, 6% there, stood whole for a
// frame and then closed (Orin, pli_ee0ea40b). `check-views.mjs` cuts off a later view, whose glass
// opens and closes by the same values.
/* global document, getComputedStyle, MutationObserver -- handed to the page */
import assert from "node:assert/strict";

import { reloadServed } from "./harness-page.mjs";

/** Where the arrival is cut off, in milliseconds from its start: `enter` is 200. */
const CUTS = [30, 60, 100];
/** The times of a leaving to read, up to the last frame before `leave` ends. */
const TIMES = [0, 16, 50, 100, 150, 199];
/** How far a second change of view follows the first, while the copy still leaves. */
const APART = 48;
/** What a frame's rounding may add to a strength read back. */
const ROUNDING = 0.005;

/**
 * Opens a conversation as the first view, cuts it off at `cut`, and shows the start screen; with
 * `again`, another conversation follows while the first one's copy leaves. Motions are held and
 * sought, so a slow runner reads the same values. Gives how strong the first card's glass, cap, and
 * words were at the cut and at each time after it: opacity times the alpha of the fill.
 */
const cutOff = (page, theme, messages, cut, again) =>
  page.evaluate(
    ([mode, count, at, second, times, apart]) =>
      new Promise((done) => {
        const strengthOf = (card, layer) => {
          const style = getComputedStyle(card, layer);
          const [, , , alpha = "1"] = style.backgroundColor.match(/[\d.]+/gu) ?? [0, 0, 0, "0"];
          return Number(style.opacity) * Number(alpha);
        };
        const read = (card) => ({
          glass: strengthOf(card, "::before"),
          cap: strengthOf(card, "::after"),
          words: Number(getComputedStyle(card.firstElementChild).opacity),
        });
        const seek = (time) => {
          for (const motion of document.getAnimations()) {
            motion.pause();
            motion.currentTime = time;
          }
        };
        // The next conversation waits unseen until its rows show; the copy leaves again from then on.
        // Heard in the commit that ends the wait, before a frame lets time pass.
        const crossing = () =>
          new Promise((begun) => {
            const waits = () => document.querySelector("[data-waits]") !== null;
            if (!waits()) return begun();
            const watch = new MutationObserver(() => {
              if (waits()) return;
              watch.disconnect();
              begun();
            });
            watch.observe(document, { subtree: true, childList: true, attributes: true });
          });
        const follow = async (shown) => {
          const copy = document.querySelector('[data-leaving] [data-glass="card"]');
          const left = [];
          if (second) {
            seek(apart);
            left.push(read(copy));
            globalThis.__mainArea.show(count + 1, mode);
            left.push(read(copy));
            await crossing();
          }
          left.push(read(copy));
          for (const time of times) {
            seek(time);
            left.push(read(copy));
          }
          done({ shown, left });
        };
        const cutHere = () => {
          const card = document.querySelector('[data-enter="first"] [data-glass="card"]');
          if (card === null || card.getAnimations({ subtree: true }).length === 0) return false;
          seek(at);
          const shown = read(card);
          globalThis.__mainArea.show("start", mode);
          void follow(shown);
          return true;
        };
        const watch = new MutationObserver(() => cutHere() && watch.disconnect());
        watch.observe(document, { subtree: true, childList: true, attributes: true });
        globalThis.__mainArea.show(count, mode);
        if (cutHere()) watch.disconnect();
      }),
    [theme, messages, cut, again, TIMES, APART],
  );

/** The copy starts from no more than what the view showed, and no part of it is ever stronger than before. */
function assertLeavesFromTheCut({ shown, left }, scene) {
  for (const part of ["glass", "cap", "words"]) {
    // Cut before its first change or after its last one, it would prove nothing.
    assert.ok(
      shown[part] > 0 && shown.words < 1,
      `${scene}: the ${part} was cut at ${shown[part].toFixed(3)}, its words at ${shown.words.toFixed(3)}`,
    );
    let last = shown[part];
    for (const [index, frame] of left.entries()) {
      assert.ok(
        frame[part] <= last + ROUNDING,
        `${scene}: the ${part} went from ${last.toFixed(3)} to ${frame[part].toFixed(3)} at reading ${index}`,
      );
      last = frame[part];
    }
    assert.ok(last < ROUNDING * 2, `${scene}: the ${part} ends its leaving at ${last.toFixed(3)}`);
  }
}

/** The checks of a conversation of `messages` cut off as the first view, in `theme`. */
export const cutOpeningChecks = (theme, messages) =>
  [false, true].map((again) => [
    `a conversation cut off as the window opens leaves from what it showed${again ? ", and as the view changes once more" : ""}, in ${theme}`,
    async (page) => {
      for (const cut of CUTS) {
        await reloadServed(page);
        await page.waitForFunction(() => globalThis.__mainArea !== undefined);
        const read = await cutOff(page, theme, messages, cut, again);
        assertLeavesFromTheCut(read, `${theme}, cut at ${cut} ms`);
      }
    },
  ]);
