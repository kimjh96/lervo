// The checks of the record of the view's moves, which `check-main-area.mjs` runs: a conversation at
// rest whose rows twitch for one painted frame leaves one record, and one that stays at rest leaves
// none. The first reader read a frame late, when the rows were already back, and recorded no twitch
// of one frame (Orin on #2180). Rows laid aside to be measured leave none either: they share one place
// above the rows in view, so read as rows of the view they seem to have moved (pli_cafee9b4). "Jump
// to latest" leaves one record for each time it shows, and none before it goes (pli_980d8097).
/* global document, requestAnimationFrame, WheelEvent -- handed to the page */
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

/** How many rows the window that lands late brings. */
const LANDED_ROWS = 40;

/**
 * Opens a conversation and lands its first window right after a frame painted, in the task before
 * the one that reads that frame, as an answer of the session host can.
 */
const landBeforeReading = (page, theme) =>
  page.evaluate(
    ([mode, rows]) =>
      new Promise((resolve) => {
        const driver = globalThis.__mainArea;
        driver.open(mode);
        const wait = globalThis.setTimeout;
        // The reading is the first timer without a wait that a frame asks for.
        globalThis.setTimeout = (run, ms, ...rest) => {
          if (ms !== 0) return wait(run, ms, ...rest);
          globalThis.setTimeout = wait;
          return wait(() => {
            driver.deliver(rows);
            run(...rest);
            resolve();
          }, 0);
        };
      }),
    [theme, LANDED_ROWS],
  );

/** How long a frame's own scripts hold the page: longer than any frame of a machine at rest. */
const HELD_MS = 150;

/** Holds the page inside one frame, and has the rows twitch in the next one. */
const twitchAfterHeldFrame = (page) =>
  page.evaluate(
    ([by, heldMs]) =>
      new Promise((resolve) => {
        const log = document.querySelector('[role="log"]');
        const room = document.createElement("div");
        room.style.height = `${by}px`;
        // A wheel that turns nothing has the frames read from here on.
        log.dispatchEvent(new WheelEvent("wheel", { deltaY: 0 }));
        requestAnimationFrame(() =>
          requestAnimationFrame((at) => {
            while (performance.now() - at < heldMs);
            requestAnimationFrame(() => {
              log.querySelector("[data-index]").before(room);
              requestAnimationFrame(() => {
                room.remove();
                resolve();
              });
            });
          }),
        );
      }),
    [TWITCH_PX, HELD_MS],
  );

/** How long the frame that takes a twitch back is held: past the time that parts two moves. */
const TAKEN_BACK_MS = 300;

/** Has the rows twitch, stand for one frame, and go back in a frame whose own scripts hold it. */
const takenBackLate = (page) =>
  page.evaluate(
    ([by, heldMs]) =>
      new Promise((resolve) => {
        const room = document.createElement("div");
        room.style.height = `${by}px`;
        requestAnimationFrame(() => {
          document.querySelector('[role="log"] [data-index]').before(room);
          requestAnimationFrame(() =>
            requestAnimationFrame((at) => {
              while (performance.now() - at < heldMs);
              room.remove();
              resolve();
            }),
          );
        });
      }),
    [TWITCH_PX, TAKEN_BACK_MS],
  );

/** Opens a conversation whose list loses its rows and gets the same ones back in one task. */
const emptiedAndBack = async (page, theme) => {
  await page.evaluate((mode) => globalThis.__mainArea.open(mode), theme);
  await page.evaluate((rows) => globalThis.__mainArea.deliver(rows), LANDED_ROWS);
  await recorded(page);
  await page.evaluate((rows) => {
    globalThis.__mainArea.deliver(0);
    globalThis.__mainArea.deliver(rows);
  }, LANDED_ROWS);
  await recorded(page);
};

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
    `rows that land between a frame and its reading are no move, in ${theme}`,
    async (page) => {
      await landBeforeReading(page, theme);
      const moves = await recorded(page);
      assert.deepEqual(moves, [], `${theme}: the landing left ${JSON.stringify(moves)}`);
    },
  ],
  [
    `a move after a frame held for ${HELD_MS} ms tells of that wait, in ${theme}`,
    async (page) => {
      await restAt(page, open, PLACES["further up"]);
      await twitchAfterHeldFrame(page);
      const moves = await recorded(page);
      const told = `${theme}: the held frame left ${JSON.stringify(moves)}`;
      assert.equal(moves.length, 1, told);
      assert.ok(moves[0].gapMs >= HELD_MS, told);
    },
  ],
  [
    `a twitch that a frame held for ${TAKEN_BACK_MS} ms takes back is one move with that wait, in ${theme}`,
    async (page) => {
      await restAt(page, open, PLACES["further up"]);
      await takenBackLate(page);
      const moves = await recorded(page);
      const told = `${theme}: the late frame left ${JSON.stringify(moves)}`;
      assert.equal(moves.length, 1, told);
      assert.partialDeepStrictEqual(moves[0], { largest: TWITCH_PX, moved: 0 }, told);
      assert.ok(moves[0].gapMs >= TAKEN_BACK_MS, told);
    },
  ],
  [
    `a twitch after the list lost its rows and got them back is recorded whole, in ${theme}`,
    async (page) => {
      await emptiedAndBack(page, theme);
      await twitch(page, 0);
      const moves = await recorded(page);
      const told = `${theme}: the twitch left ${JSON.stringify(moves)}`;
      assert.equal(moves.length, 1, told);
      assert.partialDeepStrictEqual(moves[0], { largest: TWITCH_PX, moved: 0 }, told);
    },
  ],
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
