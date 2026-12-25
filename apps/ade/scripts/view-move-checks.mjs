// The checks of the record of the view's moves, which `check-main-area.mjs` runs: a conversation at
// rest whose rows twitch for one painted frame leaves one record, and one that stays at rest leaves
// none. The first reader read a frame late, when the rows were already back, and recorded no twitch
// of one frame (Orin on #2180).
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** How far the rows twitch: past a line of text, so the live end does not take it for following. */
const TWITCH_PX = 40;
/** How long painted frames show the view at rest: past the time that ends a move. */
const RESTED_MS = 600;
/** Where the view rests, in px above the conversation's end. */
const PLACES = { "at the live end": 0, "further up": 400 };

/**
 * How late the frame that takes a twitch back comes: at once, or as late as on a loaded machine,
 * past the time that ends a move at rest.
 */
const LATE_MS = { "": 0, " with its next frame late": 300 };

/** Puts room above the mounted rows inside one frame and takes it back inside the next. */
const twitch = (page, late) =>
  page.evaluate(
    ([by, lateMs]) =>
      new Promise((resolve) => {
        const room = document.createElement("div");
        room.style.height = `${by}px`;
        requestAnimationFrame(() => {
          document.querySelector('[role="log"] [data-index]').before(room);
          requestAnimationFrame((at) => {
            while (performance.now() - at < lateMs);
            room.remove();
            resolve();
          });
        });
      }),
    [TWITCH_PX, late],
  );

/**
 * Waits until painted frames have shown the view for `RESTED_MS`, and one more was read. The time
 * alone does not tell: a loaded machine can let it pass with no frame painted.
 */
const rested = (page) =>
  page.evaluate(
    (forMs) =>
      new Promise((resolve) => {
        let first;
        let before;
        const frame = (at) => {
          first ??= at;
          if (before - first > forMs) requestAnimationFrame(() => setTimeout(resolve, 0));
          else requestAnimationFrame(frame);
          before = at;
        };
        requestAnimationFrame(frame);
      }),
    RESTED_MS,
  );

/** The moves recorded since the last call, once the view has rested. */
const recorded = async (page) => {
  await rested(page);
  return page.evaluate(() => globalThis.__mainArea.takeMoves());
};

export const viewMoveChecks = (theme, open) =>
  Object.entries(PLACES).flatMap(([place, up]) =>
    Object.entries(LATE_MS).map(([lateness, late]) => [
      `a twitch of one frame ${place}${lateness} is recorded, and rest is not, in ${theme}`,
      async (page) => {
        await open(page);
        await page.evaluate((by) => {
          document.querySelector('[role="log"]').scrollTop -= by;
        }, up);
        await recorded(page);
        assert.deepEqual(await recorded(page), [], `${theme}: rest ${place} left a record`);
        await twitch(page, late);
        const moves = await recorded(page);
        assert.deepEqual(
          moves.map(({ largest, moved }) => ({ largest, moved })),
          [{ largest: TWITCH_PX, moved: 0 }],
          `${theme}: the twitch ${place}${lateness} left ${JSON.stringify(moves)}`,
        );
      },
    ]),
  );
