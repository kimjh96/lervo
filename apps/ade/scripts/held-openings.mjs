// Holds the spaces a harness page opens, so the machine's speed has no part in what a scene reads. A
// runner that drew no frame for longer than an opening takes ended it unseen, and the scene took the
// rows for ones that went at once (run 53013596033).
/* global Element -- handed to the page */

/**
 * Holds every opening the page makes from now on at its start, from the moment it is made. The page
 * then has `__openings`: `at(part)` puts each at that part of its time, `of(rows)` counts those of the
 * rows themselves, `keep()` holds no later one, and `run()` lets the held run on from where they
 * stand and holds no later one either.
 *
 * Only scripts open a space. A style's fade changes no height and is left alone: the page lets go of
 * one that ended, and WebKit crashes as it next lists the motions once a script paused such a one
 * again (`compareAnimationsByCompositeOrder`).
 */
export const holdOpenings = (page) =>
  page.evaluate(() => {
    const held = [];
    const { animate } = Element.prototype;
    Element.prototype.animate = function (...given) {
      const opening = animate.apply(this, given);
      // The page starts a motion on its first frame, by its start time: a held one takes none.
      Object.defineProperty(opening, "startTime", {
        configurable: true,
        get: () => null,
        set: () => {},
      });
      opening.pause();
      held.push(opening);
      return opening;
    };
    globalThis.__openings = {
      at(part) {
        for (const opening of held)
          opening.currentTime = opening.effect.getComputedTiming().endTime * part;
      },
      of: (rows) => held.filter(({ effect }) => rows.includes(effect.target)).length,
      keep() {
        Element.prototype.animate = animate;
      },
      run() {
        this.keep();
        for (const opening of held) {
          delete opening.startTime;
          opening.play();
        }
      },
    };
  });
