// The layout check's long conversation, read back through its earlier pages and down again through
// the later pages the window's bound dropped (ADE motion, "Following the stream"; pli_8ba71878,
// pli_293eb314). A reader who scrolls sees each row move by exactly what they scrolled, while pages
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
// moves no row they read: the room under the rows takes back what it changes (pli_39f42f88).
// Between those pages the reader opens a line in view, which pushes the rows below it away by
// their own hand: the room takes none of that height, so the last later page that ends the room
// gives none of it back as a jump (Bora on #1678).
// Last, the reader reads a little above the live end in short bursts, resting between them, while
// the agent's reply streams below: each rest lets the reply's text land and start to flow in at its
// pace, and the reader's next burst must hold that pace too, or the reply grows below them and the
// list writes over their scroll (pli_293eb314).
/* global document, Element, getComputedStyle, requestAnimationFrame, WheelEvent -- handed to the page */
import assert from "node:assert/strict";

import { REPOSITORY_ROOT } from "./interface-sources.mjs";
import { readTokensSync } from "./token-file.mjs";

/** How long after the reader's last input their scroll rests, the app's token. */
const REST_MS = Number.parseFloat(
  readTokensSync(REPOSITORY_ROOT, "layout").motion.duration.scrollRest.$value,
);
/**
 * The most of a phase's steps whose frame may come after the scroll rested: past it, the scene
 * read a reader who stops after each step rather than one who scrolls.
 */
const MOST_RESTED = 0.5;
/** How far one wheel step scrolls, a quick wheel. */
const STEP_PX = 60;
/** How far a row may stray in a step and still read as standing still: subpixel rounding. */
const STILL_PX = 1;
const RESTED_PX = 1 / 64; // A rest moves the held row less than a layout unit: none (pli_b157f0b4).
/**
 * The most steps up, and the most steps down between one later page's landing and the next or the
 * end: enough to scroll through the scene's eight pages at `STEP_PX`. Down counts from each landing,
 * because how far a landing puts the end below the reader is the platform's text layout: on macOS
 * the last landing left 58205 px below the reader, on Linux CI 84222 px, past a count from the
 * first step (pli_c053a5bb).
 */
const STEPS = 2400;
/** Steps at the start that wait for a page still on its way before the reader stops. */
const WAITS = 10;
/** How long the reader rests before the row they hold is read again: past the scroll's rest. */
const REST_READ_MS = 600;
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
 * How far the row the reader holds moves while they rest, as what waited lands, with the row's
 * index and the view's distance from the start on both sides of the rest, and the writes the list
 * made in it with the scroll each found, so a failure names where the row went and who moved it.
 */
const rested = (page, wait) =>
  page.evaluate(async (ms) => {
    const row = globalThis.__held;
    const log = document.querySelector('[role="log"]');
    const read = () => ({
      connected: row?.isConnected === true,
      index: row?.dataset.index ?? null,
      top: row?.isConnected === true ? row.getBoundingClientRect().top : null,
      rows: log.querySelectorAll("[data-index]").length,
      scrollTop: log.scrollTop,
      scrollHeight: log.scrollHeight,
    });
    globalThis.__wrote = [];
    const before = read();
    await new Promise((done) => setTimeout(done, ms));
    await new Promise((done) => requestAnimationFrame(done));
    const after = read();
    const moved = before.top !== null && after.top !== null ? after.top - before.top : null;
    return { moved, before, after, wrote: globalThis.__wrote };
  }, wait);

/**
 * One step: holds the row given by `globalThis.__held`, or the row nearest the view's middle when
 * that one left the view, turns the wheel by `step` (up when positive), and reads in the painted
 * frame how far the held row moved, how far the reader scrolled, whether the list follows the live
 * end, and whether it shows the conversation's end.
 */
const turn = (page, step) =>
  page.evaluate(
    async ({ by, rest }) => {
      const log = document.querySelector('[role="log"]');
      let scroller = log;
      while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
        scroller = scroller.parentElement;
      // A list that lays out from its end scrolls to positions below zero, its end's position.
      const fromStart = () =>
        scroller.scrollTop +
        (getComputedStyle(scroller).flexDirection === "column-reverse"
          ? scroller.scrollHeight - scroller.clientHeight
          : 0);
      const fromEnd = () => scroller.scrollHeight - scroller.clientHeight - fromStart();
      if (globalThis.__writes === undefined) {
        globalThis.__writes = 0;
        // Each write that is not the reader's keeps how it was made, what it asked, who made it,
        // and how long after the reader's last input it came, so a failure names the code that
        // wrote, not only that something did.
        const count = (how, value) => {
          if (globalThis.__reader === true) return;
          globalThis.__writes += 1;
          const at = performance.now();
          globalThis.__wrote.push({
            how,
            value: JSON.stringify(value),
            found: scroller.scrollTop,
            at,
            since: Math.round(at - globalThis.__moved),
            by: (new Error().stack ?? "").split("\n").slice(2, 7).join(" < "),
          });
        };
        // The browser reports the reader's scroll a frame later, which the list reads as their
        // scroll still moving; after the list's own write, the next report is that write's.
        scroller.addEventListener(
          "scroll",
          () => {
            if (globalThis.__wrote.length === 0) globalThis.__moved = performance.now();
          },
          { passive: true },
        );
        const top = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
        Object.defineProperty(scroller, "scrollTop", {
          configurable: true,
          get() {
            return top.get.call(this);
          },
          set(value) {
            count("scrollTop", value);
            top.set.call(this, value);
          },
        });
        for (const name of ["scroll", "scrollBy", "scrollTo"]) {
          const write = scroller[name];
          scroller[name] = function (...args) {
            count(name, args[0]);
            return write.apply(this, args);
          };
        }
      }
      const began = performance.now();
      globalThis.__wrote = [];
      const view = scroller.getBoundingClientRect();
      const inView = (row) => {
        if (row?.isConnected !== true) return false;
        const top = row.getBoundingClientRect().top;
        return top >= view.top && top <= view.bottom - 40;
      };
      let row = globalThis.__held;
      if (!inView(row)) {
        const middle = (view.top + view.bottom) / 2;
        row = null;
        for (const candidate of log.querySelectorAll("[data-index]")) {
          const box = candidate.getBoundingClientRect();
          if (box.bottom < view.top || box.top > view.bottom) continue;
          if (
            row === null ||
            Math.abs(box.top - middle) < Math.abs(row.getBoundingClientRect().top - middle)
          )
            row = candidate;
        }
        globalThis.__held = row;
      }
      const before = row?.getBoundingClientRect().top ?? null;
      const from = scroller.scrollTop;
      globalThis.__moved = performance.now();
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -by, bubbles: true }));
      globalThis.__reader = true;
      scroller.scrollTop = from - by;
      globalThis.__reader = false;
      // What the reader scrolled: one step, or as far as the browser let them. Where the list ends is
      // the browser's rounding of its height, not zero: Linux WebKit ended this list at 1, and a step
      // that reached it scrolled 8 px from -7 (pli_c053a5bb).
      const scrolled = from - scroller.scrollTop;
      // The agent's reply grows in the same moment, before the browser sends the scroll's event: a
      // view that learns of the reader's scroll only from that event follows the reply and pulls the
      // reader back to the live end (pli_293eb314).
      globalThis.__layout.earlierDelta();
      await new Promise((done) => requestAnimationFrame(done));
      // A frame's animations advance before its frame callbacks, and a row measured anew is kept in
      // place only after layout, before the paint: the read waits for the painted frame, or it saw
      // a space that grew in that frame before the view kept the reader's row.
      await new Promise((done) => setTimeout(done));
      // The list kept the held row while it still lays it out. A step can carry a row near the view's
      // top past it by the scroll alone, and the row still stands where the reader left it: Linux
      // WebKit held a row 31 px into the view and a 60 px step left it 29 px above (pli_39f42f88).
      const kept = before !== null && row.isConnected;
      const wrote = globalThis.__wrote.map((write) => ({
        ...write,
        at: Math.round(write.at - began),
      }));
      return {
        kept,
        moved: kept ? row.getBoundingClientRect().top - before : null,
        // Why a held row was not kept: none was in view, or the list let it go.
        left: kept ? null : row === null ? "none" : "list",
        scrolled,
        fromStart: fromStart(),
        fromEnd: fromEnd(),
        live: scroller.dataset.live === "true",
        // The item the window ends at, which moves on as a later page lands below the reader.
        windowEnd: globalThis.__layout.earlierEnd() ?? null,
        ended: log.querySelector("[data-last]") !== null,
        // The writes that came while the reader's scroll moved, before it rested.
        writes: wrote.filter((write) => write.since < rest).length,
        // When each write came within the step and after the reader's input, and how long the step
        // took: a step longer than the scroll's rest lets what waited land inside it.
        wrote,
        took: Math.round(performance.now() - began),
        rested: performance.now() - globalThis.__moved >= rest,
      };
    },
    { by: step, rest: REST_MS },
  );

/**
 * Notes a step whose held row moved but by the scroll, a step the list wrote in while the reader's
 * scroll moved, and a step whose frame came after it rested.
 */
const note = (step, after, { strays, writes, rests }) => {
  if (after.kept && Math.abs(after.moved - after.scrolled) >= STILL_PX)
    strays.push({ step, moved: Math.round(after.moved * 10) / 10, scrolled: after.scrolled });
  if (after.writes > 0)
    writes.push({ step, writes: after.writes, took: after.took, wrote: after.wrote });
  if (after.rested) rests.push({ step, took: after.took, wrote: after.wrote });
};

/** Fails a phase most of whose steps rested: it read no scroll, only a reader who stops. */
const scrolledEnough = (phase, { rests, steps }) =>
  assert.ok(
    rests.length <= steps * MOST_RESTED,
    `${phase}, the scroll rested before the frame in ${String(rests.length)} of ${String(steps)} steps: ${JSON.stringify(rests.slice(0, 4))}`,
  );

/** Turns the wheel up step by step to the conversation's start. */
const scrollUp = async (page) => {
  const found = { strays: [], writes: [], rests: [] };
  let steps = 0;
  let waited = 0;
  let fromStart = null;
  for (; steps < STEPS && waited < WAITS; steps += 1) {
    const after = await turn(page, STEP_PX);
    note(steps, after, found);
    waited = after.fromStart === 0 ? waited + 1 : 0;
    fromStart = after.fromStart;
  }
  return { ...found, steps, fromStart };
};

/**
 * Turns the wheel down step by step to the live end. Each later page lands below the reader while
 * they scroll, and the row they hold must move by their scroll alone, whatever it changes there.
 * Should the reader reach the end of what the list shows first, they rest, the page lands below
 * them, and the row must stay where it stands. The step that reaches the live end follows the
 * agent's reply from there, as the list does at the live end.
 */
const scrollDown = async (page) => {
  const found = { strays: [], writes: [], rests: [] };
  const landings = [];
  let steps = 0;
  let landed = 0;
  let ended = false;
  let end = null;
  let opened = null;
  for (; steps - landed < STEPS && !ended; steps += 1) {
    // Between two later pages, the reader opens a line they read: its details push the rows below
    // it away from the end, a move of the reader's own that the room under the rows must not take
    // and give back when the last later page lands (Bora on #1678).
    if (opened === null && landings.length > 0) opened = await openInView(page);
    const after = await turn(page, -STEP_PX);
    // A later page that landed while the reader rested within reach of it can reach the live end,
    // so the step that reaches the end is the live one. There the list follows the agent's reply,
    // and what waited for the reader lands at once, so that step is not judged by their scroll.
    if (after.live) {
      ended = after.ended;
      break;
    }
    note(steps, after, found);
    // A later page that joined the window in this step landed below the reader, and the row they
    // hold is judged by what they scrolled.
    if (end !== null && after.windowEnd !== end) {
      // A row the list let go, or one that moved by more than the reader scrolled.
      landings.push({
        step: steps,
        moved: after.kept ? after.moved - after.scrolled : null,
        left: after.left,
        scrolled: after.scrolled,
      });
      landed = steps;
    }
    end = after.windowEnd;
    if (after.fromEnd > 0) continue;
    ended = after.ended;
    if (ended) break;
    landings.push({ step: steps, ...(await rested(page, REST_READ_MS)) });
    landed = steps;
  }
  return { ...found, landings, steps, ended, opened };
};

/**
 * Opens the closed line nearest the view's middle, as a reader who opens one they read, holds the
 * row it stands in, and reads how far that row moved once the line's space settled.
 */
const openInView = (page) =>
  page.evaluate(async (wait) => {
    const log = document.querySelector('[role="log"]');
    const view = log.getBoundingClientRect();
    const middle = (view.top + view.bottom) / 2;
    let button = null;
    for (const candidate of log.querySelectorAll('[aria-expanded="false"]')) {
      const box = candidate.getBoundingClientRect();
      if (box.top < view.top || box.bottom > view.bottom) continue;
      const distance = Math.abs(box.top - middle);
      if (button === null || distance < Math.abs(button.getBoundingClientRect().top - middle))
        button = candidate;
    }
    if (button === null) return null;
    const row = button.closest("[data-index]");
    globalThis.__held = row;
    const before = row.getBoundingClientRect().top;
    button.click();
    await new Promise((done) => setTimeout(done, wait));
    await new Promise((done) => requestAnimationFrame(done));
    return {
      expanded: button.getAttribute("aria-expanded"),
      moved: row.isConnected ? row.getBoundingClientRect().top - before : null,
    };
  }, REST_READ_MS);

/** Waits `count` painted frames in the page. */
const frames = (page, count) =>
  page.evaluate(async (left) => {
    for (let frame = 0; frame < left; frame += 1)
      await new Promise((done) => requestAnimationFrame(done));
  }, count);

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
        `the held row moved in ${String(strayed.length)} of ${String(down.landings.length)} later pages landing below the reader, after a line opened (${JSON.stringify(down.opened)})`,
      );
      const near = await nearTheEnd(page);
      scrolledEnough("above the streaming reply", near);
      assert.deepEqual(
        { strays: near.strays.slice(0, 12), writes: near.writes.slice(0, 12) },
        { strays: [], writes: [] },
        `above the streaming reply, the held row strayed from the scroll in ${String(near.strays.length)} and the list wrote its own scroll position in ${String(near.writes.length)} of ${String(near.steps)} steps`,
      );
    },
};
