// Plays a view's fade by the frames the page draws, so the machine's speed has no part in what a scene
// reads of it. A runner without a graphics device took 120 to 150 ms for a frame of a question's glass,
// and 1 to 3.6 s for each of the first six it drew, one for each blur radius. So the 200 ms of a fade
// held two frames, three fades in a row were too short to read, and `main` was red for it (pli_b04fed4d).
/* global document, MutationObserver -- handed to the page */
import { REPOSITORY_ROOT } from "./interface-sources.mjs";
import { readTokensSync } from "./token-file.mjs";

/** The frames a fade takes: as many as a screen of 60 Hz draws in its 200 ms. */
export const FADE_FRAMES = 12;
/** How long a view fades in for, in ms. */
const FADE_MS = Number.parseFloat(
  readTokensSync(REPOSITORY_ROOT, "framed-fade").motion.duration.enter.$value,
);

/**
 * Gives the page `__fades`. A scene calls `hold()` just before it changes to another view, and the
 * fade of the view that arrives is held at its start, from the commit that begins it. It calls `next()`
 * after each frame it has read: that moves the held fade on by one of its frames, ends it after the
 * last, and answers whether it moved one.
 *
 * Only what the fade began with is held. A motion that starts while it runs, such as a space that
 * opens when it should wait, goes on by the page's own clock and shows in the frames read. So does a
 * timer, unless it was set for later than a fade lasts: on a person's screen that one comes after the
 * fade, so it waits until the view has arrived. One such is the limit after which words name the wait
 * for a view: a slow runner passed it, and the reply card left with the view before and opened anew,
 * which is another scene (`view-wait-checks.mjs`). The page comes from `watchTimers`.
 */
export const frameFades = (page) =>
  page.evaluate(
    ([count, lasts]) => {
      const shown = () => document.querySelector("main [data-views] > :not([inert])");
      const arrives = (view) => view.hasAttribute("data-enter") || view.hasAttribute("data-waits");
      let held = [];
      let drawn = 0;
      let left = null;
      let releaseTimers = null;
      const faded = new WeakSet();
      const holdArriving = () => {
        const views = "main [data-views] > [data-enter]:not([inert])";
        for (const view of document.querySelectorAll(views)) {
          if (faded.has(view)) continue;
          faded.add(view);
          drawn = 0;
          held = view.getAnimations({ subtree: true }).filter(({ effect }) => {
            const { endTime } = effect.getComputedTiming();
            return endTime > 0 && endTime !== Infinity;
          });
          for (const fade of held) {
            // The page starts a motion on its first frame, by its start time: a held one takes none.
            Object.defineProperty(fade, "startTime", {
              configurable: true,
              get: () => null,
              set: () => {},
            });
            fade.pause();
            fade.currentTime = 0;
          }
        }
      };
      const next = () => {
        if (held.length === 0) {
          const view = shown();
          if (releaseTimers !== null && view !== left && !arrives(view)) {
            releaseTimers();
            releaseTimers = null;
          }
          return false;
        }
        drawn += 1;
        if (drawn < count) {
          for (const fade of held)
            fade.currentTime = (fade.effect.getComputedTiming().endTime * drawn) / count;
          return true;
        }
        for (const fade of held) {
          delete fade.startTime;
          fade.finish();
        }
        held = [];
        return true;
      };
      const hold = () => {
        left = shown();
        releaseTimers = globalThis.__holdTimers(lasts);
        new MutationObserver(holdArriving).observe(document.querySelector("main"), {
          attributeFilter: ["data-enter"],
          childList: true,
          subtree: true,
        });
      };
      globalThis.__fades = { hold, next };
    },
    [FADE_FRAMES, FADE_MS],
  );
