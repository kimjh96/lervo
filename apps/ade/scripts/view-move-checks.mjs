// The checks of the record of the view's moves, which `check-main-area.mjs` runs: a conversation at
// rest whose rows twitch for one painted frame leaves one record, and one that stays at rest leaves
// none. The first reader read a frame late, when the rows were already back, and recorded no twitch
// of one frame (Orin on #2180). Rows laid aside to be measured leave none either: they share one place
// above the rows in view, so read as rows of the view they seem to have moved (pli_cafee9b4).
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** How far the rows twitch: past a line of text, so the live end does not take it for following. */
const TWITCH_PX = 40;
/** Past the reader's last frame at rest and the time that ends a move. */
const RESTED_MS = 600;
/** Where the view rests, in px above the conversation's end. */
const PLACES = { "at the live end": 0, "further up": 400 };

/** Puts room above the mounted rows inside one frame and takes it back inside the next. */
const twitch = (page) =>
  page.evaluate(
    (by) =>
      new Promise((resolve) => {
        const room = document.createElement("div");
        room.style.height = `${by}px`;
        requestAnimationFrame(() => {
          document.querySelector('[role="log"] [data-index]').before(room);
          requestAnimationFrame(() => {
            room.remove();
            resolve();
          });
        });
      }),
    TWITCH_PX,
  );

/** How many rows, from the first on screen, are laid aside with those above them. */
const LAID_ASIDE = 3;

/**
 * Lays rows aside inside one frame, as the list does with rows it only measures, and lets them back
 * inside the next. The flow starts after them meanwhile, so the rows that stay do not move.
 */
const layAside = (page) =>
  page.evaluate(
    (count) =>
      new Promise((resolve) => {
        const log = document.querySelector('[role="log"]');
        const rows = [...log.querySelectorAll("[data-index]")];
        const { top } = log.getBoundingClientRect();
        const first = rows.findIndex((row) => row.getBoundingClientRect().bottom > top);
        const aside = rows.slice(0, first + count);
        const flow = rows[0].parentElement;
        const start = flow.style.insetBlockStart;
        const room = aside.reduce((sum, row) => sum + row.offsetHeight, 0);
        requestAnimationFrame(() => {
          for (const row of aside) row.dataset.aside = "true";
          flow.style.insetBlockStart = `${Number.parseFloat(start) + room}px`;
          requestAnimationFrame(() => {
            for (const row of aside) delete row.dataset.aside;
            flow.style.insetBlockStart = start;
            resolve(aside.length);
          });
        });
      }),
    LAID_ASIDE,
  );

/** The moves recorded since the last call, once the view has rested. */
const recorded = async (page) => {
  await page.waitForTimeout(RESTED_MS);
  return page.evaluate(() => globalThis.__mainArea.takeMoves());
};

/** Opens the conversation and rests `up` px above its end, with nothing recorded. */
const restAt = async (page, open, up) => {
  await open(page);
  await page.evaluate((by) => {
    document.querySelector('[role="log"]').scrollTop -= by;
  }, up);
  await recorded(page);
};

export const viewMoveChecks = (theme, open) => [
  ...Object.entries(PLACES).map(([place, up]) => [
    `a twitch of one frame ${place} is recorded, and rest is not, in ${theme}`,
    async (page) => {
      await restAt(page, open, up);
      assert.deepEqual(await recorded(page), [], `${theme}: a view at rest ${place} left a record`);
      await twitch(page);
      const moves = await recorded(page);
      assert.deepEqual(
        moves.map(({ largest, moved }) => ({ largest, moved })),
        [{ largest: TWITCH_PX, moved: 0 }],
        `${theme}: the twitch ${place} left ${JSON.stringify(moves)}`,
      );
    },
  ]),
  [
    `rows laid aside to be measured are no move, in ${theme}`,
    async (page) => {
      await restAt(page, open, PLACES["further up"]);
      assert.ok((await layAside(page)) >= LAID_ASIDE, `${theme}: no rows to lay aside`);
      const moves = await recorded(page);
      assert.deepEqual(moves, [], `${theme}: rows laid aside left ${JSON.stringify(moves)}`);
    },
  ],
];
