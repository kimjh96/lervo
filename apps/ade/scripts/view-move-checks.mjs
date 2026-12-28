// The checks of the record of the view's moves, which `check-main-area.mjs` runs: a conversation at
// rest whose rows twitch for one painted frame leaves one record, and one that stays at rest leaves
// none. The first reader read a frame late, when the rows were already back, and recorded no twitch
// of one frame (Orin on #2180). Rows laid aside to be measured leave none either: they share one place
// above the rows in view, so read as rows of the view they seem to have moved (pli_cafee9b4). "Jump
// to latest" leaves one record for each time it shows, and none before it goes (pli_980d8097).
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
  await rested(page);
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

/** Ways the view scrolls with nobody's input heard, and by a wheel. */
const SCROLLS = {
  "a scroll no input tells of": (page, by) =>
    page.evaluate((px) => {
      document.querySelector('[role="log"]').scrollTop += px;
    }, by),
  "a wheel": async (page, by) => {
    await page.locator('[role="log"]').hover();
    await page.mouse.wheel(0, by);
  },
};

/** Has `scroll` move the view by `by` px, and answers the jump's showings that ended until it rests. */
const jumpsAfter = async (page, scroll, by) => {
  await scroll(page, by);
  await rested(page);
  return page.evaluate(() => globalThis.__mainArea.takeJumps());
};

export const viewMoveChecks = (theme, open) => [
  ...Object.entries(PLACES).flatMap(([place, up]) =>
    Object.entries(LATE_MS).map(([lateness, late]) => [
      `a twitch of one frame ${place}${lateness} is recorded, and rest is not, in ${theme}`,
      async (page) => {
        await restAt(page, open, up);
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
  ),
  ...Object.entries(SCROLLS).map(([kind, scroll]) => [
    `the jump's showing after ${kind} is recorded once, as it goes, in ${theme}`,
    async (page) => {
      const up = PLACES["further up"];
      await open(page);
      await rested(page);
      assert.deepEqual(
        await jumpsAfter(page, scroll, 0),
        [],
        `${theme}: rest at the end left a record`,
      );
      assert.deepEqual(
        await jumpsAfter(page, scroll, -up),
        [],
        `${theme}: a shown jump was recorded`,
      );
      const jumps = await jumpsAfter(page, scroll, up);
      const told = `${theme}: the jump left ${JSON.stringify(jumps)}`;
      assert.equal(jumps.length, 1, told);
      const [{ shownMs, atEndMs, ...shown }] = jumps;
      const turnedUp = kind === "a wheel";
      assert.partialDeepStrictEqual(
        shown,
        {
          live: true,
          up: true,
          turnedUp,
          written: 0,
          farthest: up,
          fromEndAfter: 0,
          closed: false,
        },
        told,
      );
      assert.ok(shown.read < 0, told);
      assert.ok(shownMs >= RESTED_MS && atEndMs > 0 && atEndMs < shownMs, told);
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
