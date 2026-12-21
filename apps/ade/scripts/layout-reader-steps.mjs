// The reader's passes through the layout check's long conversation (ADE motion, "Following the
// stream"; pli_8ba71878, pli_293eb314): wheel steps up to its start or down to its live end, rests
// at the end of what the list shows, and a line opened in view, each judged by how far the row the
// reader holds moved in the frames the browser painted; what wrote the scroll is kept as evidence.
// `layout-earlier.mjs` and `layout-landings.mjs` send them in their own orders;
// `layout-reader-frames.mjs` reads each frame.
import assert from "node:assert/strict";

import { openInView, REST_READ_MS, rested, turn } from "./layout-reader-frames.mjs";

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

/**
 * Notes a step whose held row was painted anywhere but where the reader's scroll put it, or that no
 * painted frame read, with the writes the list made in it, and a step whose frame came after the
 * scroll rested. A write of the list's own is no failure by itself: the list keeps the reader's rows
 * by writing the change of the rows below them, and only a row the reader sees move is one
 * (pli_750bd8c7). A step that ends where the room under the newest row still shows is not judged
 * by the scroll: the view moves with the agent's reply there, as at the live end.
 */
export const note = (step, after, { strays, rests }) => {
  if (
    (after.kept && !after.endRoomInView && Math.abs(after.moved - after.scrolled) >= STILL_PX) ||
    after.left === "unpainted"
  )
    strays.push({
      step,
      moved: after.moved === null ? null : Math.round(after.moved * 10) / 10,
      scrolled: after.scrolled,
      // Where it strayed: how far above the end, and the item the window ended at.
      fromEnd: Math.round(after.fromEnd),
      windowEnd: after.windowEnd,
      // What changed in height from the held row down, which moved it by more than the scroll.
      below: after.below,
      // How many painted frames read the row, and the list's writes in the step.
      painted: after.painted,
      wrote: after.wrote,
      probe: after.probe,
    });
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
  const found = { strays: [], rests: [] };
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
  const found = { strays: [], rests: [] };
  const landings = [];
  let steps = 0;
  let landed = 0;
  let ended = false;
  // How many later pages had landed before the step.
  let pages = null;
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
    // No write is the list's to make while the reader scrolls, the step that lands the last later
    // page included: the room under the rows holds only the place of the pages the window let go,
    // and a page it cannot take whole, or one that would leave room below the live end, waits for
    // the reader's rest (`landsWhole`). Allowed one write once the window held the live end, the
    // pass hid 1,318.5 px written over the reader's scroll in 5 of 5 runs (Bora on #1678). The held
    // row is judged by the reader's scroll in every step.
    note(steps, after, found);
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
        below: after.below,
        endRoomInView: after.endRoomInView,
      });
      landed = steps;
      // A reader who stops after a page landed: what waited lands while they rest, and the row
      // they hold stays where it stands. Once a page brings the window to the live end, what lands
      // after it is the agent's next reply, so the reader reads on instead: resting after each let
      // the next reply land in the rest, and at e976c20a5 the last 23 of 27 pages landed one reply
      // each, 31 to 1,306 px above the end, and on Linux CI the scene did not finish within 600 s
      // (pli_750bd8c7).
      if (rest && !after.holdsLiveEnd)
        landings.push({ step: steps, ...(await rested(page, REST_READ_MS)) });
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
