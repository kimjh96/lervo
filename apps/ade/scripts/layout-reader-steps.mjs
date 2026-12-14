// The reader's steps through the layout check's long conversation (ADE motion, "Following the
// stream"; pli_8ba71878, pli_293eb314): one wheel step at a time, a rest, a line opened in view,
// each read in the painted frame for how far the row the reader holds moved and what wrote the
// scroll. `layout-earlier.mjs` and `layout-landings.mjs` send them in their own orders.
//
// The step moves the list itself rather than through the browser's wheel: how far one wheel turn
// scrolls, and in which frame, is the platform's (Linux WebKit scrolls it smoothly over several
// frames, macOS WebKit can apply it a frame late), so a step through `page.mouse.wheel` reads the
// platform, not the view. The wheel event still goes first, as a real wheel's does, so the view
// reads the reader's own scroll.
/* global document, Element, getComputedStyle, requestAnimationFrame, WheelEvent -- handed to the page */
import assert from "node:assert/strict";

import { REPOSITORY_ROOT } from "./interface-sources.mjs";
import { readTokensSync } from "./token-file.mjs";

/** How long after the reader's last input their scroll rests, the app's token. */
export const REST_MS = Number.parseFloat(
  readTokensSync(REPOSITORY_ROOT, "layout").motion.duration.scrollRest.$value,
);
/**
 * The most of a phase's steps whose frame may come after the scroll rested: past it, the scene
 * read a reader who stops after each step rather than one who scrolls.
 */
export const MOST_RESTED = 0.5;
/** How far one wheel step scrolls, a quick wheel. */
export const STEP_PX = 60;
/** How far a row may stray in a step and still read as standing still: subpixel rounding. */
export const STILL_PX = 1;
export const RESTED_PX = 1 / 64; // A rest moves the held row less than a layout unit: none (pli_b157f0b4).
/**
 * The most steps up, and the most steps down between one later page's landing and the next or the
 * end: enough to scroll through the scene's eight pages at `STEP_PX`. Down counts from each landing,
 * because how far a landing puts the end below the reader is the platform's text layout: on macOS
 * the last landing left 58205 px below the reader, on Linux CI 84222 px, past a count from the
 * first step (pli_c053a5bb).
 */
export const STEPS = 2400;
/**
 * Steps at the start, or rests at the end of what the list shows, that wait for a page still on
 * its way before the reader stops.
 */
export const WAITS = 10;
/** How long the reader rests before the row they hold is read again: past the scroll's rest. */
export const REST_READ_MS = 600;
/**
 * How far the row the reader holds moves while they rest, as what waited lands, with the row's
 * index and the view's distance from the start on both sides of the rest, and the writes the list
 * made in it with the scroll each found, so a failure names where the row went and who moved it.
 * The row's move is counted from where the last step or opened line left it
 * (`globalThis.__heldAt`), so what lands between that read and the rest counts too: 76 replies
 * that landed there moved the row by about 23,000 px, and a rest that read the row only after they
 * landed saw it still (pli_39f42f88).
 */
export const rested = (page, wait) =>
  page.evaluate(async (ms) => {
    const log = document.querySelector('[role="log"]');
    let scroller = log;
    while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
      scroller = scroller.parentElement;
    // The row the last step held, or, when the list let it go in that step, the row in view
    // nearest the middle: the reader rests on what they see.
    let row = globalThis.__held;
    const held = row?.isConnected === true;
    if (!held) {
      const view = scroller.getBoundingClientRect();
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
    const read = () => ({
      connected: row?.isConnected === true,
      index: row?.dataset.index ?? null,
      top: row?.isConnected === true ? row.getBoundingClientRect().top : null,
      rows: log.querySelectorAll("[data-index]").length,
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
    });
    globalThis.__wrote = [];
    const before = read();
    if (held && before.top !== null && typeof globalThis.__heldAt === "number")
      before.top = globalThis.__heldAt;
    await new Promise((done) => setTimeout(done, ms));
    // The read waits for the painted frame, as a step's does. Read in the animation frame, it saw a
    // reply below that grew in that frame before the view kept the reader's row: the row read
    // 36.64 px off and painted where it was, in 4 of 4 such rests under a runner's load
    // (2026-12-15; pli_39f42f88).
    await new Promise((done) => requestAnimationFrame(done));
    await new Promise((done) => setTimeout(done));
    const after = read();
    const moved = before.top !== null && after.top !== null ? after.top - before.top : null;
    return { moved, held, before, after, wrote: globalThis.__wrote };
  }, wait);

/**
 * One step: holds the row given by `globalThis.__held`, or the row nearest the view's middle when
 * that one left the view, turns the wheel by `step` (up when positive), and reads in the painted
 * frame how far the held row moved, how far the reader scrolled, whether the list follows the live
 * end, and whether it shows the conversation's end.
 */
export const turn = (page, step) =>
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
      globalThis.__heldAt = row?.isConnected === true ? row.getBoundingClientRect().top : null;
      const wrote = globalThis.__wrote.map((write) => ({
        ...write,
        at: Math.round(write.at - began),
      }));
      const settled = {
        fromEnd: fromEnd(),
        windowEnd: globalThis.__layout.earlierEnd() ?? null,
        laterLanded: globalThis.__layout.earlierLaterLanded(),
        holdsLiveEnd: globalThis.__layout.earlierHoldsLiveEnd(),
        took: Math.round(performance.now() - began),
        rested: performance.now() - globalThis.__moved >= rest,
      };
      // Whether the list follows the live end is what the view rendered once it heard the step's
      // scroll. The browser sends the scroll's event before the painted frame, and the view renders
      // what it heard in a task after that event, so a read in the painted frame can still see the
      // window before the step: the step that reached the live end read as away from it, and the
      // agent's reply then moved the rows of a rest the check held there (pli_39f42f88).
      await new Promise((done) => requestAnimationFrame(done));
      await new Promise((done) => setTimeout(done));
      return {
        kept,
        moved: kept ? globalThis.__heldAt - before : null,
        // Why a held row was not kept: none was in view, or the list let it go.
        left: kept ? null : row === null ? "none" : "list",
        scrolled,
        fromStart: fromStart(),
        fromEnd: settled.fromEnd,
        live: scroller.dataset.live === "true",
        // The item the window ends at, which moves on as a later page lands below the reader.
        windowEnd: settled.windowEnd,
        // How many later pages have landed in the window, which only a later page moves on: the
        // agent's replies also move the window's end while it reaches the live end.
        laterLanded: settled.laterLanded,
        // Whether the window holds the live end, with no later item left for the room below it.
        holdsLiveEnd: settled.holdsLiveEnd,
        ended: log.querySelector("[data-last]") !== null,
        // The writes that came while the reader's scroll moved, before it rested.
        writes: wrote.filter((write) => write.since < rest).length,
        // When each write came within the step and after the reader's input, and how long the step
        // took: a step longer than the scroll's rest lets what waited land inside it.
        wrote,
        took: settled.took,
        rested: settled.rested,
      };
    },
    { by: step, rest: REST_MS },
  );

/**
 * Notes a step whose held row moved but by the scroll, a step the list wrote in while the reader's
 * scroll moved, and a step whose frame came after it rested.
 */
export const note = (step, after, { strays, writes, rests }) => {
  if (after.kept && Math.abs(after.moved - after.scrolled) >= STILL_PX)
    strays.push({
      step,
      moved: Math.round(after.moved * 10) / 10,
      scrolled: after.scrolled,
      // Where it strayed: how far above the end, and the item the window ended at.
      fromEnd: Math.round(after.fromEnd),
      windowEnd: after.windowEnd,
    });
  if (after.writes > 0)
    writes.push({ step, writes: after.writes, took: after.took, wrote: after.wrote });
  if (after.rested) rests.push({ step, took: after.took, wrote: after.wrote });
};

/** Fails a phase most of whose steps rested: it read no scroll, only a reader who stops. */
export const scrolledEnough = (phase, { rests, steps }) =>
  assert.ok(
    rests.length <= steps * MOST_RESTED,
    `${phase}, the scroll rested before the frame in ${String(rests.length)} of ${String(steps)} steps: ${JSON.stringify(rests.slice(0, 4))}`,
  );

/** Turns the wheel up step by step to the conversation's start. */
export const scrollUp = async (page) => {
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
 * agent's reply from there, as the list does at the live end. `open` opens a line in view after
 * the first later page lands; `rest` rests after each later page lands.
 */
export const scrollDown = async (page, { open = true, rest = false } = {}) => {
  const found = { strays: [], writes: [], rests: [] };
  const landings = [];
  let steps = 0;
  let landed = 0;
  let ended = false;
  // How many later pages had landed before the step.
  let pages = null;
  // The one write the room under a window at the live end may make while the reader scrolls.
  let returns = 1;
  let opened = null;
  // Rests at the end of what the list shows since a later page last landed, and the last step.
  let idle = 0;
  let last = null;
  for (; steps - landed < STEPS && idle < WAITS && !ended; steps += 1) {
    // Between two later pages, the reader opens a line they read: its details push the rows below
    // it away from the end, a move of the reader's own that no later page that lands may give back
    // as a jump (Bora on #1678).
    if (open && opened === null && landings.length > 0) opened = await openInView(page);
    const after = await turn(page, -STEP_PX);
    last = after;
    // A later page that landed while the reader rested within reach of it can reach the live end,
    // so the step that reaches the end is the live one. There the list follows the agent's reply,
    // and what waited for the reader lands at once, so that step is not judged by their scroll.
    if (after.live) {
      ended = after.ended;
      break;
    }
    const paged = pages !== null && after.laterLanded !== pages;
    // Once the window holds the live end, no later item is left for the room it kept below its
    // last row, and that room returns with one write that takes back the row's move as it comes
    // within a view of the reader, even while they scroll (ADE motion, "Following the stream"):
    // held until they rested, it left 1,178 px with no row below a reader who scrolled on. Where
    // that falls depends on when the last page lands and how far the reader read, so it is not
    // tied to one step: the pass may hold that one write once the window holds the live end, and a
    // second, or a write before then, is not the list's to make. Tied to the step that rendered the
    // last row, it missed the write the page brought 13,000 px above it (2026-12-15; pli_39f42f88).
    // The held row is judged by the reader's scroll in every step.
    const returned = after.holdsLiveEnd ? Math.min(after.writes, returns) : 0;
    returns -= returned;
    note(steps, { ...after, writes: after.writes - returned }, found);
    // A later page that joined the window in this step landed below the reader, and the row they
    // hold is judged by what they scrolled. The agent's replies move the window's end too, about one
    // each second, once the window reaches the live end: counted as pages, each rested and began the
    // steps' bound anew, and a reader slower than the replies never reached the end (CI on #1678).
    if (paged) {
      idle = 0;
      // A row the list let go, or one that moved by more than the reader scrolled.
      landings.push({
        step: steps,
        moved: after.kept ? after.moved - after.scrolled : null,
        left: after.left,
        scrolled: after.scrolled,
      });
      landed = steps;
      // A reader who stops after a page landed: what waited lands while they rest, and the row
      // they hold stays where it stands.
      if (rest) landings.push({ step: steps, ...(await rested(page, REST_READ_MS)) });
    }
    pages = after.laterLanded;
    if (after.fromEnd > 0) continue;
    ended = after.ended;
    if (ended) break;
    // The reader rests at the end of what the list shows, and the page that waits lands below
    // them, which the next step counts as a landing. A rest that brings none counts toward
    // `WAITS`: counted from each rest instead, the steps' bound began anew with every rest, and a
    // page that never came kept the reader resting until CI cancelled the job, with no line
    // printed (CI on #1678, runs at 022139d86 through 276e094c3).
    landings.push({ step: steps, ...(await rested(page, REST_READ_MS)) });
    idle += 1;
  }
  // Where the reader stopped, so a pass that never reached the end says what the list showed.
  const stopped =
    last === null
      ? null
      : {
          fromEnd: last.fromEnd,
          live: last.live,
          ended: last.ended,
          windowEnd: last.windowEnd,
          laterLanded: last.laterLanded,
          holdsLiveEnd: last.holdsLiveEnd,
        };
  return { ...found, landings, steps, ended, opened, idle, stopped };
};

/**
 * Opens the closed line nearest the view's middle, as a reader who opens one they read, holds the
 * row it stands in, and reads how far that row moved once the line's space settled.
 */
export const openInView = (page) =>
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
    globalThis.__heldAt = row.isConnected ? row.getBoundingClientRect().top : null;
    return {
      expanded: button.getAttribute("aria-expanded"),
      moved: row.isConnected ? globalThis.__heldAt - before : null,
    };
  }, REST_READ_MS);

/** Waits `count` painted frames in the page. */
export const frames = (page, count) =>
  page.evaluate(async (left) => {
    for (let frame = 0; frame < left; frame += 1)
      await new Promise((done) => requestAnimationFrame(done));
  }, count);
