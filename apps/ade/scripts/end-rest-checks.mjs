// Where the conversation's list ends, which `check-main-area.mjs` runs. A scroll rests on whole pixels
// and a row can be parts of one tall, so the newest message went up or down by a part of a pixel beside
// the status line as the rows above a conversation just opened landed (pli_a8ec26c3). The list now ends
// on a whole pixel (`endRest`), at the live end only, and only where it is longer than its view.
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { lane, LANDED_MS } from "./opening-still-checks.mjs";

/** How many rows a long conversation holds: more than land at once, so most land after it shows. */
const LONG = 120;
/** How many messages a conversation shorter than its view begins with, and how many come to it. */
const SHORT = 1;
const CAME = 4;
/**
 * How many a conversation holds whose reader comes back: with so many, and a reply under way, the part
 * the length ends on is another once a message came, so the end is another than the one left.
 */
const RETURNED = 300;
/** How long a row that came, or a scroll, is given to come to rest, in ms. */
const RESTS_MS = 450;
/** How far a reader goes up before a message comes, in px. */
const AWAY_PX = 300;
/** A history of so many pages, each of which lands when the scene says so, with the newest shown. */
const PAGES = 6;
/** How far a reader goes up to ask for the page before, in px: past the top of what is loaded. */
const TO_TOP_PX = 30_000;
/** How long the rows of a page take to be measured and to land, in ms. */
const PAGE_LANDS_MS = 2_500;
/** How far a row may stand from its place, in px: a layout's own error. */
const SAME_PX = 0.05;

/**
 * Opens a conversation with `rows` and reads, after each frame, the room between its newest row and the
 * status line, and where the line stands, from the first frame that shows rows on.
 */
const roomsAbove = (page, theme, rows) =>
  page.evaluate(
    async ([mode, items, watched]) => {
      const driver = globalThis.__mainArea;
      const rooms = [];
      const last = [];
      driver.open(mode);
      driver.bringLanes([items]);
      const start = performance.now();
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
    [theme, rows, 2 * LANDED_MS],
  );

/**
 * Brings messages one by one to a conversation that does not fill its view, and answers every place its
 * first row stood in, for as long as there was nothing to scroll.
 */
const firstRowPlaces = (page) =>
  page.evaluate(
    async ([came, watched]) => {
      const log = document.querySelector('main [role="log"]');
      const places = [];
      let fills = false;
      for (let at = 0; at < came && !fills; at += 1) {
        globalThis.__mainArea.arrive("message", 30_000 + at);
        const start = performance.now();
        while (performance.now() - start < watched && !fills) {
          await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
          fills = log.scrollHeight > log.clientHeight;
          if (!fills)
            places.push(log.querySelector('[data-index="0"]').getBoundingClientRect().top);
        }
      }
      return places;
    },
    [CAME, RESTS_MS],
  );

/**
 * Lands the page the list asked for while the reader rests, and answers how much longer the list got
 * and every place the first row in view stood in.
 */
const placesAsPageLands = (page) =>
  page.evaluate(async (watched) => {
    const log = document.querySelector('main [role="log"]');
    const { top } = log.getBoundingClientRect();
    const row = [...log.querySelectorAll("[data-index]:not([data-aside])")]
      .filter((each) => each.getBoundingClientRect().top >= top)
      .sort((one, other) => one.getBoundingClientRect().top - other.getBoundingClientRect().top)[0];
    const places = [row.getBoundingClientRect().top];
    const length = log.scrollHeight;
    globalThis.__mainArea.landPage();
    const start = performance.now();
    while (performance.now() - start < watched && row.isConnected) {
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
      places.push(row.getBoundingClientRect().top);
    }
    return { places, longer: log.scrollHeight - length, stays: row.isConnected };
  }, PAGE_LANDS_MS);

/** How the newest row rests: its room to what floats over the end, the room it is due, and the scroll left. */
const atRest = (page) =>
  page.evaluate(() => {
    const log = document.querySelector('main [role="log"]');
    const dock = log.parentElement.lastElementChild;
    const rows = [...log.querySelectorAll("[data-index]")];
    const end = Math.max(...rows.map((row) => row.getBoundingClientRect().bottom));
    return {
      room: dock.getBoundingClientRect().top - end,
      due: Number.parseFloat(getComputedStyle(dock).getPropertyValue("--space-20")),
      left: log.scrollHeight - log.clientHeight - log.scrollTop,
    };
  });

/** How far apart the farthest two of these places are. */
const apart = (places) => Math.max(...places) - Math.min(...places);
const told = (places) => [...new Set(places.map((place) => place.toFixed(2)))].join(", ");

/** `show` brings a conversation of so many messages at rest, ending as named. */
export const endRestChecks = (theme, show) => [
  [
    `the room above the status line holds as the rows above land, in ${theme}`,
    async (page) => {
      const { rooms, landed } = await roomsAbove(page, theme, lane(1, LONG));
      assert.ok(rooms.length > 1, `${theme}: the conversation never showed`);
      assert.ok(landed > 0, `${theme}: no row landed after the conversation showed`);
      for (const [at, what] of ["the room", "the line"].entries()) {
        const places = rooms.map((each) => each[at]);
        assert.ok(
          apart(places) <= SAME_PX,
          `${theme}: ${what} went ${apart(places).toFixed(2)} px: ${told(places)}`,
        );
      }
    },
  ],
  [
    `a conversation shorter than its view keeps its first row still as messages come, in ${theme}`,
    async (page) => {
      await show(page, SHORT);
      const places = await firstRowPlaces(page);
      assert.ok(places.length > 1, `${theme}: the conversation filled its view at once`);
      assert.ok(apart(places) <= SAME_PX, `${theme}: the first row stood at ${told(places)}`);
    },
  ],
  [
    `a reader back at the end stands at it, whatever came meanwhile, in ${theme}`,
    async (page) => {
      await show(page, RETURNED, "reply");
      const box = await page.locator('main [role="log"]').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let round = 0; round < CAME; round += 1) {
        await page.mouse.wheel(0, -AWAY_PX);
        await page.waitForTimeout(RESTS_MS);
        await page.evaluate((at) => globalThis.__mainArea.arrive("message", at), 40_000 + round);
        await page.waitForTimeout(RESTS_MS);
        assert.ok((await atRest(page)).left > SAME_PX, `${theme}: the reader never left the end`);
        await page.mouse.wheel(0, 3 * AWAY_PX);
        await page.waitForTimeout(2 * RESTS_MS);
        const { room, due, left } = await atRest(page);
        const says = `${theme}, return ${round + 1}: the room is ${room.toFixed(2)} px of ${due}, and ${left} px are left`;
        assert.ok(left <= SAME_PX && Math.abs(room - due) <= SAME_PX, says);
      }
    },
  ],
  [
    `a page that lands above a reader at rest moves no row in view, in ${theme}`,
    async (page) => {
      await show(page, RETURNED, "reply");
      await page.evaluate((pages) => globalThis.__mainArea.readBack(pages, null), PAGES);
      await page.waitForTimeout(RESTS_MS);
      const box = await page.locator('main [role="log"]').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let round = 1; round < PAGES; round += 1) {
        await page.mouse.wheel(0, -TO_TOP_PX);
        await page.waitForTimeout(2 * RESTS_MS);
        const { places, longer, stays } = await placesAsPageLands(page);
        assert.ok(longer > AWAY_PX, `${theme}, page ${round}: nothing landed`);
        assert.ok(stays, `${theme}, page ${round}: the row in view was made anew`);
        const says = `${theme}, page ${round}: the row in view stood at ${told(places)}`;
        assert.ok(apart(places) <= SAME_PX, says);
      }
    },
  ],
];
