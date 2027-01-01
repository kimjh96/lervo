// Where the conversation's list ends, which `check-main-area.mjs` runs. A scroll rests on whole pixels
// and a row can be parts of one tall, so the newest message went up or down by a part of a pixel beside
// the status line as the rows above a conversation just opened landed (pli_a8ec26c3). The list now shows
// with its end on a whole pixel, and from then on each row in view keeps its part of one (`endRest`).
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { lane } from "./opening-still-checks.mjs";
import { QUIET_FRAMES, scrollDrawn, settle } from "./page-settle.mjs";

const LOG = 'main [role="log"]';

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
/** How long a row that came is watched, in ms. */
const RESTS_MS = 450;
/** How far a reader goes up before a message comes, in px. */
const AWAY_PX = 300;
/** A history of so many pages, each of which lands when the scene says so, with the newest shown. */
const PAGES = 6;
/** How far a reader goes up to ask for the page before, in px: past the top of what is loaded. */
const TO_TOP_PX = 30_000;
const TURNS_TO_TOP = 10;
/** The least a page that lands is watched, and the longest it is waited for, in ms. */
const PAGE_LANDS_MS = 2_500;
const PAGE_LIMIT_MS = 15_000;
/** How far a row may stand from its place, in px: a layout's own error. */
const SAME_PX = 0.05;

/**
 * Opens a conversation with `rows` and reads, after each frame, the room between its newest row and the
 * status line, and where the line stands, from the first frame that shows rows on until all have landed.
 */
async function roomsAbove(page, theme, rows) {
  await page.evaluate(
    ([mode, items]) => {
      const driver = globalThis.__mainArea;
      const rooms = [];
      const last = [];
      let reads = true;
      // A timer would count as work the page still has to do (`settle`).
      const afterFrame = new MessageChannel();
      const read = () => {
        if (!reads) return;
        requestAnimationFrame(() => afterFrame.port2.postMessage(null));
        const list = document.querySelector('main [role="log"] > [data-placed]');
        const shown = [...(list?.querySelectorAll("[data-index]") ?? [])];
        if (shown.length === 0) return;
        last.push(Math.max(...shown.map((row) => Number(row.dataset.index))));
        const end = Math.max(...shown.map((row) => row.getBoundingClientRect().bottom));
        const line = document.querySelector("main [data-working-line]").getBoundingClientRect().top;
        rooms.push([line - end, line]);
      };
      afterFrame.port1.onmessage = read;
      globalThis.__roomsRead = () => {
        reads = false;
        return { rooms, landed: last.at(-1) - last[0] };
      };
      driver.open(mode);
      driver.bringLanes([items]);
      read();
    },
    [theme, rows],
  );
  await settle(page);
  return page.evaluate(() => globalThis.__roomsRead());
}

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
  page.evaluate(
    async ([watched, limit, quietFrames]) => {
      const log = document.querySelector('main [role="log"]');
      const { top } = log.getBoundingClientRect();
      const row = [...log.querySelectorAll("[data-index]:not([data-aside])")]
        .filter((each) => each.getBoundingClientRect().top >= top)
        .sort(
          (one, other) => one.getBoundingClientRect().top - other.getBoundingClientRect().top,
        )[0];
      const places = [row.getBoundingClientRect().top];
      const length = log.scrollHeight;
      globalThis.__mainArea.landPage();
      const start = performance.now();
      let long = length;
      let quiet = 0;
      // A slow page lands its rows later, so it is over once the list got longer and stays as long.
      const over = () =>
        performance.now() - start >= watched && long > length && quiet >= quietFrames;
      while (!over() && performance.now() - start < limit && row.isConnected) {
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
        places.push(row.getBoundingClientRect().top);
        quiet = log.scrollHeight === long ? quiet + 1 : 0;
        long = log.scrollHeight;
      }
      return { places, longer: log.scrollHeight - length, stays: row.isConnected };
    },
    [PAGE_LANDS_MS, PAGE_LIMIT_MS, QUIET_FRAMES],
  );

/**
 * Brings messages one by one to a conversation at its live end, and answers for each the part of a pixel
 * its first row in view had gone and how tall the list was, after every frame. A row whose part changes
 * is drawn again, and so was each in view in every frame of a message's opening (pli_3e678b88).
 */
const partsInView = (page) =>
  page.evaluate(
    async ([came, watched]) => {
      const log = document.querySelector('main [role="log"]');
      const told = [];
      for (let at = 0; at < came; at += 1) {
        const top = log.getBoundingClientRect().top;
        const row = [...log.querySelectorAll("[data-index]")].find(
          (each) => each.getBoundingClientRect().top >= top,
        );
        const frames = [];
        const stood = row.getBoundingClientRect().top;
        const start = performance.now();
        globalThis.__mainArea.arrive("message", 50_000 + at);
        while (performance.now() - start < watched) {
          await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
          const went = row.getBoundingClientRect().top - stood;
          frames.push({ part: went - Math.round(went), long: log.scrollHeight });
        }
        told.push(frames);
      }
      return told;
    },
    [CAME, RESTS_MS],
  );

/** Wheels by `px` and waits until the scroll and the list rest. */
async function wheels(page, px) {
  await page.mouse.wheel(0, px);
  await scrollDrawn(page, LOG, 0);
  await settle(page);
}

/**
 * Wheels up until the list has asked for its page `nth` and rests. A row over the view is measured as
 * the reader comes to it, which can put the top further off than one turn of the wheel went.
 */
async function asksForPage(page, nth) {
  for (let turn = 0; turn < TURNS_TO_TOP; turn += 1) {
    await wheels(page, -TO_TOP_PX);
    if ((await page.evaluate(() => globalThis.__mainArea.pagesRead().asked)) >= nth) return;
  }
  assert.fail(`the list never asked for page ${nth}`);
}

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
    `a message that opens moves the rows over it by whole pixels alone, in ${theme}`,
    async (page) => {
      await show(page, LONG);
      for (const [at, frames] of (await partsInView(page)).entries()) {
        const says = `${theme}, message ${at + 1}`;
        assert.ok(new Set(frames.map(({ long }) => long)).size > 2, `${says}: it never opened`);
        const parts = frames.map(({ part }) => part);
        assert.ok(
          apart(parts) <= SAME_PX,
          `${says}: the first row in view went by parts of a pixel ${told(parts)}`,
        );
      }
    },
  ],
  [
    `a reader back at the end stands at it, whatever came meanwhile, in ${theme}`,
    async (page) => {
      await show(page, RETURNED, "reply");
      const box = await page.locator(LOG).boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let round = 0; round < CAME; round += 1) {
        await wheels(page, -AWAY_PX);
        await page.evaluate((at) => globalThis.__mainArea.arrive("message", at), 40_000 + round);
        await settle(page);
        assert.ok((await atRest(page)).left > SAME_PX, `${theme}: the reader never left the end`);
        await wheels(page, 3 * AWAY_PX);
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
      await settle(page);
      const box = await page.locator('main [role="log"]').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let round = 1; round < PAGES; round += 1) {
        await asksForPage(page, round);
        const { places, longer, stays } = await placesAsPageLands(page);
        assert.ok(longer > AWAY_PX, `${theme}, page ${round}: nothing landed`);
        assert.ok(stays, `${theme}, page ${round}: the row in view was made anew`);
        const says = `${theme}, page ${round}: the row in view stood at ${told(places)}`;
        assert.ok(apart(places) <= SAME_PX, says);
      }
    },
  ],
];
