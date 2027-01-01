// Plays a view's fade by the frames the page draws, so the machine's speed has no part in what a scene
// reads of it. A runner without a graphics device took 120 to 150 ms for a frame of a question's glass,
// so the 200 ms of a fade held two of them, and now and then one frame took over a second (run
// 53179514608): three fades in a row were too short to read, and `main` was red for it (pli_b04fed4d).
/* global document, MutationObserver -- handed to the page */

/** The frames a fade takes: as many as a screen of 60 Hz draws in its 200 ms. */
export const FADE_FRAMES = 12;

/**
 * Gives the page `__fades`. From `hold()` on, the fade of each view that arrives is held at its start,
 * from the commit that begins it. A scene calls `next()` after each frame it has read: it moves the
 * held fade on by one of its frames, ends it after the last, and answers whether it moved one.
 *
 * Only what the fade began with is held. A motion that starts while it runs, such as a space that
 * opens when it should wait, goes on by the page's own clock and shows in the frames read. So does a
 * timer, unless it was set for later than a fade lasts: on a person's screen that one comes after
 * the fade, so it waits until the view's mark is off. The page comes from `watchTimers`.
 */
export const frameFades = (page) =>
  page.evaluate((count) => {
    let held = [];
    let drawn = 0;
    let releaseTimers = null;
    const faded = new WeakSet();
    const arriving = () =>
      document.querySelectorAll("main [data-views] > [data-enter]:not([inert])");
    const hold = () => {
      for (const view of arriving()) {
        if (faded.has(view)) continue;
        faded.add(view);
        drawn = 0;
        held = view.getAnimations({ subtree: true }).filter(({ effect }) => {
          const { endTime } = effect.getComputedTiming();
          return endTime > 0 && endTime !== Infinity;
        });
        const lasts = held.map(({ effect }) => effect.getComputedTiming().endTime);
        if (held.length > 0) releaseTimers = globalThis.__holdTimers(Math.max(...lasts));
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
        if (releaseTimers === null || arriving().length > 0) return false;
        releaseTimers();
        releaseTimers = null;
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
    globalThis.__fades = {
      next,
      hold: () =>
        new MutationObserver(hold).observe(document.querySelector("main"), {
          attributeFilter: ["data-enter"],
          childList: true,
          subtree: true,
        }),
    };
  }, FADE_FRAMES);
