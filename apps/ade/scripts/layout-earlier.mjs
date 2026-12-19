// The layout check's long conversation, read back through its earlier pages and, after a reconnect
// that missed more than a page at the live end, down again through the later pages (ADE motion,
// "Following the stream"; pli_8ba71878, pli_293eb314, pli_d4bef702). A reader who scrolls sees each row move by exactly what they scrolled, while pages
// land and rows mount and are measured: a row that moves by anything else is the view jumping
// under the reader. Each step turns the wheel once, moves the list by one wheel step as the wheel
// does, and reads in the painted frame where the row the reader holds stands, up until the reader
// reaches the conversation's start and no page is left to land, then down until the live end.
//
// The step moves the list itself rather than through the browser's wheel: how far one wheel turn
// scrolls, and in which frame, is the platform's (Linux WebKit scrolls it smoothly over several
// frames, macOS WebKit can apply it a frame late), so a step through `page.mouse.wheel` reads the
// platform, not the view. The wheel event still goes first, as a real wheel's does, so the view
// reads the reader's own scroll.
//
// While the reader scrolls, the list writes no scroll position of its own (pli_40fa7ee0): on macOS
// the scrolling thread owns the position during a wheel or trackpad scroll, so a write from the
// page lands a frame late or over the reader's next step, which the reader sees as stutter. The
// browser keeps the reader's place itself; each step counts the writes that are not the reader's
// and came before the scroll rested. A step whose frame comes later than the rest, as on a loaded
// CI runner, is a reader who stopped: what waited lands inside it, and only the row they hold
// judges that landing (pli_c053a5bb).
// An agent works at the live end all the while, so what changes below the reader waits for the
// scroll to rest and then lands without moving the row the reader holds. A later page lands below
// the reader while they scroll, with a long turn whose line it closes and a notice it ends, and
// moves no row they read: the browser keeps their place (pli_39f42f88).
// Between those pages the reader opens a line in view, which pushes the rows below it away by
// their own hand, and no later page that lands gives any of that height back as a jump (Bora on
// #1678).
// Last, the reader reads a little above the live end in short bursts, resting between them, while
// the agent's reply streams below: each rest lets the reply's text land and start to flow in at its
// pace, and the reader's next burst must hold that pace too, or the reply grows below them and the
// list writes over their scroll (pli_293eb314).
//
// A second check reads up to the window's start, where the list asks for the earlier page, and
// rests there while the read gets no answer; the read then fails. Its line must show whole in the
// view, where the reader rests, and move no row they read: a line that opened its place only with
// the failure opened above the view, since the scroller keeps the reader's distance from its end,
// and the reader never saw it (44 px above the view in the real window; pli_f95bf0dc).
/* global document, requestAnimationFrame, WheelEvent -- handed to the page */
import assert from "node:assert/strict";

import { frames, REST_MS, REST_READ_MS, rested, turn } from "./layout-reader-frames.mjs";
import {
  RESTED_PX,
  scrollDown,
  scrolledEnough,
  scrollUp,
  STEP_PX,
  STILL_PX,
  note,
} from "./layout-reader-steps.mjs";

/** How many wheel steps above the live end the reader reads while the agent's reply streams. */
const NEAR_STEPS = 5;
/** Bursts of wheel steps near the live end; each ends where it started, under `NEAR_STEPS`. */
const BURSTS = 12;
/**
 * One burst's wheel steps: up and back down, never as far as the live end, and long enough that
 * the reply grows by more than a line while the list holds it.
 */
const BURST = [STEP_PX, STEP_PX, STEP_PX, -STEP_PX, -STEP_PX, -STEP_PX];
/** How many frames each step of a burst takes, so the burst holds the list for its own while. */
const BURST_FRAMES = 4;
/**
 * How long the reader rests between bursts: just past the scroll's rest, so what the list held
 * lands and the reply's new text has only begun to flow in when the next burst starts.
 */
const BURST_REST_MS = REST_MS + 20;

/**
 * Reads a little above the live end in bursts while the agent's reply streams below the reader,
 * resting between them, and notes each step whose held row strayed or that the list wrote in. The
 * reader first rests at the live end, where what waited out their scroll down lands and the list
 * follows the reply, which moves the rows by the reply's growth, not by their scroll.
 */
const nearTheEnd = async (page) => {
  const found = { strays: [], writes: [], rests: [] };
  await page.waitForTimeout(REST_READ_MS);
  let steps = 0;
  for (; steps < NEAR_STEPS; steps += 1) note(steps, await turn(page, STEP_PX), found);
  for (let burst = 0; burst < BURSTS; burst += 1) {
    await page.waitForTimeout(BURST_REST_MS);
    for (const by of BURST) {
      note(steps, await turn(page, by), found);
      steps += 1;
      await frames(page, BURST_FRAMES);
    }
  }
  return { ...found, steps };
};

/**
 * Where a reader resting at the window's start stands: the first row whose top is in the view. The
 * page keeps that row's element: a row's index counts from the newest row, so each item that lands
 * at the live end renumbers it, and an index read later finds the row below it (71 px lower on a
 * loaded CI runner, where the row itself never moved; pli_750bd8c7).
 */
const restingAtStart = (page) =>
  page.evaluate(() => {
    const log = document.querySelector('[role="log"]');
    const view = log.getBoundingClientRect();
    const row = [...log.querySelectorAll("[data-index]")].find(
      (shown) => shown.getBoundingClientRect().top >= view.top,
    );
    globalThis.__resting = row ?? null;
    return {
      index: row?.getAttribute("data-index") ?? null,
      top: row === undefined ? null : row.getBoundingClientRect().top - view.top,
      fromStart: log.scrollTop + log.scrollHeight - log.clientHeight,
    };
  });

/** The checks; each opens the layout page itself. */
export const earlierChecks = {
  "a reader scrolling up through earlier pages and down through later ones sees rows move only by the scroll":
    async (page) => {
      await page.evaluate(() => globalThis.__layout.earlier());
      await page.waitForSelector('[role="log"] [data-index]');
      await page.waitForTimeout(800);
      const result = await scrollUp(page);
      const { strays } = result;
      scrolledEnough("scrolling up", result);
      assert.equal(
        result.fromStart,
        0,
        `the reader did not reach the start: ${JSON.stringify({ ...result, strays: strays.slice(0, 12) })}`,
      );
      assert.deepEqual(
        strays.slice(0, 12),
        [],
        `the held row strayed from the scroll in ${String(strays.length)} of ${String(result.steps)} steps`,
      );
      assert.deepEqual(
        result.writes.slice(0, 12),
        [],
        `the list wrote its own scroll position in ${String(result.writes.length)} of ${String(result.steps)} steps`,
      );
      const rest = await rested(page, REST_READ_MS);
      assert.ok(
        rest.moved !== null && Math.abs(rest.moved) < RESTED_PX,
        `the held row moved ${String(rest.moved)} px while the reader rested: ${JSON.stringify(rest)}`,
      );
      // Every earlier page the reader read past the bound dropped the window's newest items, which
      // wait in later pages, and no row they read moved for it (pli_3245e595).
      const bound = await page.evaluate(() => ({
        most: globalThis.__layout.earlierMostItems(),
        limit: globalThis.__layout.windowItems().most,
        holdsLiveEnd: globalThis.__layout.earlierHoldsLiveEnd(),
      }));
      assert.ok(
        bound.most > 0 && bound.most <= bound.limit && !bound.holdsLiveEnd,
        `the window held more items than its bound while the reader read back: ${JSON.stringify(bound)}`,
      );
      // A reconnect that missed more than a page leaves later pages to read down through, past the
      // ones the bound left.
      await page.evaluate(() => globalThis.__layout.earlierReconnect());
      assert.ok(
        !(await page.evaluate(() => globalThis.__layout.earlierHoldsLiveEnd())),
        "the window held the live end after a reconnect that missed more than a page",
      );
      const down = await scrollDown(page);
      scrolledEnough("scrolling down", down);
      const strayed = down.landings.filter(
        (landing) => landing.moved === null || Math.abs(landing.moved) >= STILL_PX,
      );
      assert.equal(
        down.opened?.expanded,
        "true",
        `the reader opened no line between later pages: ${JSON.stringify(down.opened)}`,
      );
      assert.ok(
        down.ended && down.landings.length > 0,
        `the reader did not read down through a later page to the end: ${JSON.stringify({ ...down, landings: down.landings.slice(0, 4) })}`,
      );
      assert.deepEqual(
        down.strays.slice(0, 12),
        [],
        `scrolling down, the held row strayed from the scroll in ${String(down.strays.length)} of ${String(down.steps)} steps`,
      );
      assert.deepEqual(
        down.writes.slice(0, 12),
        [],
        `scrolling down, the list wrote its own scroll position in ${String(down.writes.length)} of ${String(down.steps)} steps`,
      );
      assert.deepEqual(
        strayed.slice(0, 4),
        [],
        `the held row moved in ${String(strayed.length)} of ${String(down.landings.length)} later pages landing below the reader, after a line opened (${JSON.stringify(down.opened)}): ${JSON.stringify(strayed.slice(0, 4))}`,
      );
      const near = await nearTheEnd(page);
      scrolledEnough("above the streaming reply", near);
      assert.deepEqual(
        { strays: near.strays.slice(0, 12), writes: near.writes.slice(0, 12) },
        { strays: [], writes: [] },
        `above the streaming reply, the held row strayed from the scroll in ${String(near.strays.length)} and the list wrote its own scroll position in ${String(near.writes.length)} of ${String(near.steps)} steps`,
      );
    },
  "an earlier page that fails while the reader rests at the window's start shows its line in view and moves no row":
    async (page) => {
      await page.evaluate(() => globalThis.__layout.earlier());
      await page.waitForSelector('[role="log"] [data-index]');
      await page.waitForTimeout(800);
      await page.evaluate(() => globalThis.__layout.earlierHoldEarlier());
      // The reader reads up to the window's start, frame by frame, until the list has asked for the
      // page and the start stays put: rows mounted at the start are measured, and the room above
      // them grows, for some frames after the list asks. Each frame's move goes after a wheel
      // event, as a real wheel's does: a write alone is not the reader's scroll, and the list
      // follows its live end over it.
      const asked = await page.evaluate(async (still) => {
        const log = document.querySelector('[role="log"]');
        for (let frame = 0, resting = 0; frame < 600 && resting < 10; frame += 1) {
          const by = log.scrollTop + log.scrollHeight - log.clientHeight;
          log.dispatchEvent(new WheelEvent("wheel", { deltaY: -by, bubbles: true }));
          log.scrollTop -= by;
          await new Promise((painted) => requestAnimationFrame(painted));
          const atStart = Math.abs(log.scrollTop + log.scrollHeight - log.clientHeight) < still;
          resting = atStart && globalThis.__layout.earlierEarlierAsked() ? resting + 1 : 0;
        }
        return globalThis.__layout.earlierEarlierAsked();
      }, STILL_PX);
      assert.ok(asked, "the list never asked for the earlier page at the window's start");
      await page.waitForTimeout(REST_READ_MS);
      const resting = await restingAtStart(page);
      assert.ok(
        resting.index !== null && Math.abs(resting.fromStart) < STILL_PX,
        `the reader does not rest at the window's start: ${JSON.stringify(resting)}`,
      );
      assert.ok(
        await page.evaluate(() => globalThis.__layout.earlierFailEarlier()),
        "no earlier read waited to fail",
      );
      await page.waitForTimeout(REST_READ_MS);
      const shown = await page.evaluate(() => {
        const log = document.querySelector('[role="log"]');
        const view = log.getBoundingClientRect();
        const row = globalThis.__resting?.isConnected === true ? globalThis.__resting : null;
        const line = log.querySelector('[role="alert"]');
        const box = line?.getBoundingClientRect();
        const hit =
          box === undefined
            ? null
            : document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return {
          rowTop: row === null ? null : row.getBoundingClientRect().top - view.top,
          line:
            box === undefined
              ? null
              : { top: box.top - view.top, bottom: box.bottom - view.top, height: box.height },
          viewHeight: view.height,
          hit: hit !== null && line.contains(hit),
        };
      });
      const { line } = shown;
      assert.ok(
        line !== null &&
          line.height > 0 &&
          line.top >= 0 &&
          line.bottom <= shown.viewHeight &&
          shown.hit,
        `the failed read's line is not whole in the view of a reader resting at the window's start: ${JSON.stringify({ resting, shown })}`,
      );
      assert.ok(
        shown.rowTop !== null && Math.abs(shown.rowTop - resting.top) < STILL_PX,
        `the failed read's line moved the row the reader rests on: ${JSON.stringify({ resting, shown })}`,
      );
    },
};
