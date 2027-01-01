// The checks of what a conversation learns after its rows were read, which `check-main-area.mjs`
// runs. The names of who speaks come with the project's list of agents, and what the session holds
// past its saved page comes with the live page. Each came after the conversation showed and carried
// every row in view up by its own height in one frame, which the owner saw as one twitch some time
// after opening (pli_064d5f30).
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { holdArrival, openedTheirSpace } from "./live-end-row-openings.mjs";

/** How many agents speak in the room, and how many rows each one's page brings. */
export const AGENTS = 3;
const ROWS = 40;
/** How late a part comes: on the conversation just shown, and once every row above it has landed. */
const LATE_MS = [300, 900];
/** How long the page is watched past the late part: past an entrance and the end of a move. */
const WATCHED_MS = 700;
/** How many rows the live page holds after the saved ones. */
const ADDED = 3;

/** How long the saved rows take to land whole, and a reader's scroll to come to rest. */
export const LANDED_MS = 900;
export const SCROLLED_MS = 300;
/**
 * Where the reader stands as the live page lands: `up` px above the end, which is at it, a little, and
 * most of a view above it.
 */
const STANDS = [0, 120, 600].map((up) => [`${up} px above the end`, { up }]);
/**
 * The same where the first of the missing rows comes `under` px below the view's top. The list takes
 * the first height of a row that starts within its start room, 62 px, for one above the reader, unless
 * that row opens its space there (Orin, pli_8a1ba0cc).
 */
const UNDER_TOP = [10, 40].map((under) => [`${under} px below the view's top`, { under }]);
/** How far off that place the scroll may rest, in px: it rests on whole pixels. */
const PLACED_PX = 1;
/** The frames within which the rows of a live page have mounted. */
const MOUNT_FRAMES = 5;
/** The fewest rows that must stay in view for a check to judge them. */
const LEAST_ROWS = 4;
/** How far a row in view may stand from its place while no arriving row has opened yet, in px. */
const STILL_PX = 1;

/**
 * How a live page differs from the saved rows other than by what follows them, by which of its rows
 * the saved ones lacked and which one says something else now. The session host names items by their
 * place, so each of the saved rows after a missing one has another ID on the live page.
 */
const DIFFERS = {
  "rows missing among those in view": { missing: [36, 37, 38] },
  "rows missing in the middle of the view": { missing: [32, 33, 34] },
  "rows missing under the first ones in view": { missing: [24, 25, 26], stands: UNDER_TOP },
  "rows missing just above the view": { missing: [24, 25, 26] },
  "rows missing far above": { missing: [5, 6, 7] },
  "an old row that says something else now, and rows after the last": {
    missing: [40, 41, 42],
    changed: 5,
  },
};

/** The saved rows and the live page of a conversation that differ so, each item named by its place. */
const pagesThatDiffer = ({ missing, changed }) => {
  const said = lane(1, ROWS + ADDED).map((item, at) => ({
    ...item,
    text: `Row ${at}. ${item.text}`,
  }));
  const placed = (items) => items.map((item, at) => ({ ...item, itemId: `item_${at}` }));
  return {
    saved: placed(said.filter((_, at) => !missing.includes(at))),
    live: placed(
      said.map((item, at) => (at === changed ? { ...item, text: `Row ${at}. Now this.` } : item)),
    ),
  };
};

/**
 * Lands `live` over the saved rows, which the reader scrolled up to `stand`, and holds the entrances
 * it brings at their start, so the machine's speed has no part in what is read. Answers how far any
 * row in view then stands from its place, how many rows above the view have yet to open, and which
 * rows stand in view before and at rest, and there again once the reader has been to the end.
 */
const landOver = (page, theme, { saved, live }, stand) =>
  page.evaluate(
    async ([mode, before, after, { up = 0, under }, limits]) => {
      const driver = globalThis.__mainArea;
      const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const log = () => document.querySelector('[role="log"]');
      const inView = () => {
        const view = log().getBoundingClientRect();
        return [...log().querySelectorAll("[data-index]")].flatMap((row) => {
          const { top, bottom } = row.getBoundingClientRect();
          const name = /Row \d+/u.exec(row.textContent)?.[0];
          return name !== undefined && bottom > view.top && top < view.bottom ? [[name, top]] : [];
        });
      };
      driver.open(mode);
      driver.bringLanes([before]);
      await pause(limits.landed);
      if (under !== undefined) {
        // The first missing row comes where the first saved row that a later one follows starts now.
        const next = before.findIndex(({ text }, at) => text !== after[at].text);
        const name = /Row \d+\./u.exec(before[next].text)[0];
        const row = [...log().querySelectorAll("[data-index]")].find((each) =>
          each.textContent.includes(name),
        );
        const below = () => row.getBoundingClientRect().top - log().getBoundingClientRect().top;
        log().scrollBy(0, below() - under);
        await pause(limits.scrolled);
        if (Math.abs(below() - under) > limits.placed)
          throw new Error(`the row stands ${below()} px under`);
      } else if (up > 0) {
        log().scrollBy(0, -up);
        await pause(limits.scrolled);
      }
      const first = inView();
      // The dock floats over the list's end, so a row that starts under it is not one being read.
      const dockTop = log().parentElement.lastElementChild.getBoundingClientRect().top;
      driver.resumeWith(after);
      // The rows mount within these frames, and each entrance is put back to its start.
      const moves = new Set();
      for (let count = 0; count < limits.frames; count += 1) {
        await frame();
        for (const move of log().getAnimations({ subtree: true })) moves.add(move);
        for (const move of moves) {
          move.pause();
          move.currentTime = 0;
        }
      }
      const held = new Map(inView());
      const went = first.map(([name, top]) =>
        held.has(name) ? Math.abs(held.get(name) - top) : 0,
      );
      const stayed = first.filter(([name]) => held.has(name)).length;
      const { top: viewTop } = log().getBoundingClientRect();
      const opensAbove = [...log().querySelectorAll("[data-index]:not([data-silent])")].filter(
        (row) => {
          const { bottom, height } = row.getBoundingClientRect();
          return height === 0 && bottom < viewTop;
        },
      ).length;
      for (const move of moves) move.play();
      await pause(limits.watched);
      const names = () =>
        inView()
          .toSorted((one, other) => one[1] - other[1])
          .map(([name]) => name);
      const rested = names();
      const fromEnd = () => log().scrollHeight - log().clientHeight - log().scrollTop;
      const away = fromEnd();
      log().scrollBy(0, away);
      await pause(limits.watched);
      log().scrollBy(0, -away);
      await pause(limits.scrolled);
      return {
        went: Math.max(...went),
        stayed,
        opensAbove,
        before: first.map(([name]) => name),
        read: first.filter(([, top]) => top < dockTop).map(([name]) => name),
        after: rested,
        returned: names(),
      };
    },
    [
      theme,
      saved,
      live,
      stand,
      {
        landed: LANDED_MS,
        scrolled: SCROLLED_MS,
        frames: MOUNT_FRAMES,
        watched: WATCHED_MS,
        placed: PLACED_PX,
      },
    ],
  );

/** Whether the rows of these names follow each other, with none left out. */
const isWhole = (names) => {
  const places = names.map((name) => Number(name.slice("Row ".length)));
  return places.every((place, at) => place === places[0] + at);
};

/** The rows of one agent's page, made between those of the others; the last one still grows. */
export const lane = (agent, rows) =>
  Array.from({ length: rows }, (_, at) => ({
    kind: "agent_message",
    itemId: `item_${agent}_${at}`,
    createdAtMs: at * AGENTS + agent,
    state: agent === 0 && at === rows - 1 ? "streaming" : "complete",
    text: `Agent ${agent} names what row ${at} found. `.repeat(1 + ((at + agent) % 5)),
  }));

/** Opens a conversation, brings `parts` in turn, and returns the moves its record kept. */
const movesOf = (page, theme, parts) =>
  page.evaluate(
    async ([mode, calls, watched]) => {
      const driver = globalThis.__mainArea;
      const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      driver.open(mode);
      for (const [after, name, ...given] of calls) {
        await pause(after);
        driver[name](...given);
      }
      await pause(watched);
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
      const shown = document.querySelectorAll('[role="log"] [data-index]').length;
      return { moves: driver.takeMoves(), shown };
    },
    [theme, parts, WATCHED_MS],
  );

/** How many rows the conversation opened holds: more than land at once, so most land after it shows. */
const LANDING_ROWS = 120;
/** How far the newest row may stand from its place beside the status line, in px: a layout's own error. */
const BESIDE_PX = 0.05;

/**
 * Opens a conversation with `rows` and reads, after each frame, the room between its newest row and
 * the status line, and where the line stands, from the first frame that shows rows on.
 */
const roomsAbove = (page, theme, rows) =>
  page.evaluate(
    async ([mode, items, watched]) => {
      const driver = globalThis.__mainArea;
      const rooms = [];
      driver.open(mode);
      driver.bringLanes([items]);
      const start = performance.now();
      const last = [];
      while (performance.now() - start < watched) {
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
        const list = document.querySelector('main [role="log"] > [data-placed]');
        const shown = [...(list?.querySelectorAll("[data-index]") ?? [])];
        if (shown.length === 0) continue;
        last.push(Math.max(...shown.map((row) => Number(row.dataset.index))));
        const end = Math.max(...shown.map((row) => row.getBoundingClientRect().bottom));
        const line = document.querySelector("main [data-working-line]").getBoundingClientRect().top;
        rooms.push([line - end, line]);
      }
      return { rooms, landed: last.at(-1) - last[0] };
    },
    [theme, rows, LANDED_MS + WATCHED_MS],
  );

export const openingStillChecks = (theme) =>
  LATE_MS.flatMap((late) => [
    [
      `no row moves as the agents' names come ${late} ms after their pages, in ${theme}`,
      async (page) => {
        const lanes = Array.from({ length: AGENTS }, (_, agent) => lane(agent, ROWS));
        const { moves, shown } = await movesOf(page, theme, [
          [0, "awaitNames"],
          [0, "bringLanes", lanes],
          [late, "nameLanes", AGENTS],
        ]);
        assert.ok(shown > 0, `${theme}: the conversation never showed`);
        assert.deepEqual(moves, [], `${theme}: the names left ${JSON.stringify(moves)}`);
      },
    ],
    [
      `what a live page adds ${late} ms after the saved rows opens its space, in ${theme}`,
      async (page) => {
        const rows = lane(1, ROWS + ADDED);
        await page.evaluate(
          async ([mode, saved, after]) => {
            globalThis.__mainArea.open(mode);
            globalThis.__mainArea.bringLanes([saved]);
            await new Promise((resolve) => setTimeout(resolve, after));
          },
          [theme, rows.slice(0, ROWS), late],
        );
        // Held at set moments of the entrance: how far one frame carries the rows is the machine's
        // speed, and a runner that dropped two frames failed that (CI run 52686238103).
        openedTheirSpace(theme, await holdArrival(page, [["resumeWith", rows]]));
      },
    ],
  ]).concat(
    [
      [
        `the room above the status line holds as the rows above land, in ${theme}`,
        async (page) => {
          const { rooms, landed } = await roomsAbove(page, theme, lane(1, LANDING_ROWS));
          assert.ok(rooms.length > 1, `${theme}: the conversation never showed`);
          assert.ok(landed > 0, `${theme}: no row landed after the conversation showed`);
          for (const [at, what] of ["the room", "the line"].entries()) {
            const places = rooms.map((each) => each[at]);
            const went = Math.max(...places) - Math.min(...places);
            assert.ok(
              went <= BESIDE_PX,
              `${theme}: ${what} went ${went.toFixed(2)} px: ${[...new Set(places.map((place) => place.toFixed(2)))].join(", ")}`,
            );
          }
        },
      ],
    ],
    Object.entries(DIFFERS).flatMap(([what, differs]) =>
      (differs.stands ?? STANDS).map(([where, stand]) => [
        `a live page with ${what} carries no row in view at once, ${where}, in ${theme}`,
        async (page) => {
          const { read, returned, ...seen } = await landOver(
            page,
            theme,
            pagesThatDiffer(differs),
            stand,
          );
          const { went, stayed, opensAbove, before, after } = seen;
          const told = `${theme}: ${JSON.stringify({ ...seen, read, returned })}`;
          assert.ok(stayed >= LEAST_ROWS, `${told}: too few rows in view to judge`);
          assert.equal(new Set(after).size, after.length, `${told}: a row shows twice`);
          // Rows missing between those a reader above the end has in view wait, and move none.
          if (stand.up !== 0 && !isWhole(read))
            assert.deepEqual(after, before, `${told}: a row went in between those being read`);
          else assert.ok(isWhole(after), `${told}: a row is left out or out of its order`);
          assert.ok(isWhole(returned), `${told}: a row is left out once the reader was at the end`);
          assert.ok(went <= STILL_PX, `${told}: a row in view went at once`);
          // Each frame of such an opening has the list write its scroll, against a wheel too.
          assert.equal(opensAbove, 0, `${told}: a row above the view opens its space`);
        },
      ]),
    ),
  );
