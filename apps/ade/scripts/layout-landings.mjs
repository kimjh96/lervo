// The layout check's long conversation, read down through later pages that land below the reader
// (ADE motion, "Following the stream"; Bora on #1678). The browser keeps the reader's place while
// what is below them changes, and the list keeps the reader's rows mounted until the virtualizer
// hears the view's new distance. Neither a later page that lands nor the rest after it may move
// the row the reader holds.
//
// The window keeps every page the reader read back, so later pages wait below a reader only after a
// reconnect that missed more than a page: each reader here reaches the conversation's start, and
// the session reconnects there. The first reader dragged the scroll bar up to the start, past rows
// the list never laid out, and wheels down, resting after each later page lands. The second opens
// a line in view in the same moment a later page lands below them, while the line's space still
// moves, and reads on down to the live end.
/* global document, getComputedStyle, requestAnimationFrame, PointerEvent -- handed to the page */
import assert from "node:assert/strict";

import { REST_READ_MS, turn } from "./layout-reader-frames.mjs";
import {
  STEP_PX,
  STEPS,
  STILL_PX,
  note,
  scrollDown,
  scrolledEnough,
  scrollUp,
  WAITS,
} from "./layout-reader-steps.mjs";

/** How far the scroll bar moves the list in each frame of a drag: several viewports, a quick drag. */
const DRAG_PX = 2400;

/**
 * Reconnects the session while the reader rests at the conversation's start, missing more than a
 * page, so the window ends before the live end and later pages wait below the reader.
 */
const reconnect = async (page) => {
  await page.waitForTimeout(REST_READ_MS);
  await page.evaluate(() => globalThis.__layout.earlierReconnect());
  assert.ok(
    !(await page.evaluate(() => globalThis.__layout.earlierHoldsLiveEnd())),
    "the window held the live end after a reconnect that missed more than a page",
  );
};

/** Opens the earlier conversation at its live end and waits for its rows to settle. */
const open = async (page) => {
  await page.evaluate(() => globalThis.__layout.earlier());
  await page.waitForSelector('[role="log"] [data-index]');
  await page.waitForTimeout(800);
};

/**
 * Drags the scroll bar up to the conversation's start: a press on the list, then one move of
 * `DRAG_PX` each frame while earlier pages land, until the start held for `WAITS` frames, then the
 * release. Returns the frames it took and where it ended.
 */
const dragUp = (page) =>
  page.evaluate(
    async ({ by, waits }) => {
      const log = document.querySelector('[role="log"]');
      let scroller = log;
      while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
        scroller = scroller.parentElement;
      const fromStart = () => scroller.scrollTop + scroller.scrollHeight - scroller.clientHeight;
      scroller.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      let frames = 0;
      let waited = 0;
      for (; frames < 4000 && waited < waits; frames += 1) {
        scroller.scrollTop -= by;
        await new Promise((done) => requestAnimationFrame(done));
        waited = fromStart() <= 0 ? waited + 1 : 0;
      }
      globalThis.dispatchEvent(new PointerEvent("pointerup"));
      return { frames, fromStart: fromStart() };
    },
    { by: DRAG_PX, waits: WAITS * 4 },
  );

/** Whether a closed line stands wholly in view, one `openAsPageLands` can open. */
const closedLineInView = (page) =>
  page.evaluate(() => {
    const log = document.querySelector('[role="log"]');
    const view = log.getBoundingClientRect();
    return [...log.querySelectorAll('[aria-expanded="false"]')].some((line) => {
      const box = line.getBoundingClientRect();
      return box.top >= view.top && box.bottom <= view.bottom;
    });
  });

/**
 * Opens the closed line nearest the view's middle and lands the later page that waits: while the
 * line's space moves (`moving`), or in the frame its space settled, after the line let go of its
 * edge and before the view judged where the line left the end (`settled`; Bora on #1678). Reads
 * how far the line and the bottom of its row moved once both settled.
 */
const openAsPageLands = (page, when = "moving") =>
  page.evaluate(
    async ({ wait, when }) => {
      const log = document.querySelector('[role="log"]');
      const view = log.getBoundingClientRect();
      const middle = (view.top + view.bottom) / 2;
      let button = null;
      for (const candidate of log.querySelectorAll('[aria-expanded="false"]')) {
        const box = candidate.getBoundingClientRect();
        if (box.top < view.top || box.bottom > view.bottom) continue;
        if (
          button === null ||
          Math.abs(box.top - middle) < Math.abs(button.getBoundingClientRect().top - middle)
        )
          button = candidate;
      }
      if (button === null) return null;
      const row = button.closest("[data-index]");
      globalThis.__held = row;
      // Details open above the pressed line, so the row grows up from its bottom: the line and
      // the rows below it hold, and the row's top moves by the details' height (76dec7ccb).
      const lineBefore = button.getBoundingClientRect().top;
      const bottomBefore = row.getBoundingClientRect().bottom;
      const end = globalThis.__layout.earlierEnd();
      const began = performance.now(); // Probe for pli_ba4e80e1, never merged.
      button.click();
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      if (when === "settled") {
        // The line lets go of its edge two frames after its space's animation finished. These
        // frames are asked for after the line's own, so the page lands just after it let go. The
        // space starts once the click's commit lays out, a frame or more after the click.
        const moving = () =>
          log
            .getAnimations({ subtree: true })
            .filter(
              (animation) =>
                (animation.playState === "running" || animation.playState === "paused") &&
                animation.effect?.getKeyframes().some((key) => "height" in key),
            );
        let spaces = moving();
        for (let count = 0; spaces.length === 0 && count < 10; count += 1) {
          await frame();
          spaces = moving();
        }
        if (spaces.length === 0) return { landed: false, spaces: 0 };
        await Promise.all(spaces.map((space) => space.finished));
        await frame();
        await frame();
      } else {
        // The page lands while the line's space opens, in a task after the click's commit, as a
        // session host's answer does: landing it inside the click would put both in one commit.
        for (let count = 0; count < 3; count += 1) await frame();
      }
      const landed = globalThis.__layout.earlierLandLater();
      await new Promise((done) => setTimeout(done, wait));
      await new Promise((done) => requestAnimationFrame(done));
      globalThis.__heldAt = row.isConnected ? row.getBoundingClientRect().top : null;
      return {
        probe: globalThis.__probe?.(log, button.getBoundingClientRect().top - lineBefore, began),
        landed,
        moved: globalThis.__layout.earlierEnd() !== end,
        expanded: button.getAttribute("aria-expanded"),
        lineMoved: button.isConnected ? button.getBoundingClientRect().top - lineBefore : null,
        bottomMoved: row.isConnected ? row.getBoundingClientRect().bottom - bottomBefore : null,
      };
    },
    { wait: REST_READ_MS, when },
  );

/** Whether the window's last row stands in the view, its bottom above the view's own. */
const windowEndInView = (page) =>
  page.evaluate((still) => {
    const log = document.querySelector('[role="log"]');
    const view = log.getBoundingClientRect();
    let lowest = -Infinity;
    for (const row of log.querySelectorAll("[data-index]"))
      lowest = Math.max(lowest, row.getBoundingClientRect().bottom);
    return lowest <= view.bottom + still;
  }, STILL_PX);

/**
 * Lands the later page that waits while the reader rests, and reads how far the lowest row in view
 * moved once it settled, with how far the view was from the list's end when it landed.
 */
const landAtRest = (page) =>
  page.evaluate(async (wait) => {
    const log = document.querySelector('[role="log"]');
    let scroller = log;
    while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
      scroller = scroller.parentElement;
    const view = log.getBoundingClientRect();
    let row = null;
    for (const candidate of log.querySelectorAll("[data-index]")) {
      const box = candidate.getBoundingClientRect();
      if (box.top < view.top || box.bottom > view.bottom) continue;
      if (row === null || box.bottom > row.getBoundingClientRect().bottom) row = candidate;
    }
    if (row === null) return null;
    const before = row.getBoundingClientRect().top;
    const fromEnd = -scroller.scrollTop;
    const end = globalThis.__layout.earlierEnd();
    const landed = globalThis.__layout.earlierLandLater();
    await new Promise((done) => setTimeout(done, wait));
    await new Promise((done) => requestAnimationFrame(done));
    return {
      landed,
      moved: globalThis.__layout.earlierEnd() !== end,
      fromEnd,
      rowMoved: row.isConnected ? row.getBoundingClientRect().top - before : null,
    };
  }, REST_READ_MS);

/** How many later pages a reader who rests at each window's end may land before the live end. */
const PAGES = 8;

/**
 * Holds the next later page, scrolls down to the window's last row (or the list's end) once the
 * list asked for that page, and lands it while the reader rests there. At the list's end a wheel
 * that moves nothing asks for nothing, so the reader turns up a step first. Counts the steps in
 * `found.steps`.
 */
const landAtWindowEnd = async (page, found) => {
  await page.evaluate(() => globalThis.__layout.earlierHoldLater());
  found.steps ??= 0;
  let asked = false;
  let turns = 0;
  let after = null;
  for (; turns < STEPS; turns += 1) {
    after = await turn(page, -STEP_PX);
    note(found.steps, after, found);
    found.steps += 1;
    asked ||= await page.evaluate(() => globalThis.__layout.earlierLaterAsked());
    // A step down scrolls by a negative amount, toward the list's end at zero.
    const stopped = -after.scrolled < STEP_PX;
    if (asked && (stopped || (await windowEndInView(page)))) break;
    if (!asked && stopped) {
      note(found.steps, await turn(page, STEP_PX), found);
      found.steps += 1;
    }
  }
  assert.ok(
    asked && turns < STEPS,
    `the reader did not reach the window's last row: ${JSON.stringify({ asked, turns, fromEnd: after?.fromEnd, scrolled: after?.scrolled, windowEnd: after?.windowEnd })}`,
  );
  await page.waitForTimeout(REST_READ_MS);
  const landing = await landAtRest(page);
  assert.ok(
    landing?.landed === true && landing.moved,
    `no later page landed while the reader rested: ${JSON.stringify(landing)}`,
  );
  return landing;
};

/** Fails a reading down whose held row strayed in a painted frame or whose later pages moved the row. */
const readDown = (phase, down) => {
  scrolledEnough(phase, down);
  assert.ok(
    down.ended && down.landings.length > 0,
    `${phase}, the reader did not read down through a later page to the end: ${JSON.stringify({ ...down, landings: down.landings.slice(0, 4) })}`,
  );
  assert.deepEqual(
    down.strays.slice(0, 12),
    [],
    `${phase}, the held row strayed from the scroll in ${String(down.strays.length)} of ${String(down.steps)} steps`,
  );
  // A landing or rest that began where the room under the newest row showed follows the agent's
  // reply, as a step there does (`note`): at e976c20a5 the drag scene's only failing rest stood
  // 18 px above the end with the newest row's end 2 px above the view's bottom, and the row grew
  // 110 px with no write (pli_750bd8c7).
  const strayed = down.landings.filter(
    (landing) =>
      landing.moved === null || (!landing.endRoomInView && Math.abs(landing.moved) >= STILL_PX),
  );
  assert.deepEqual(
    strayed.slice(0, 4),
    [],
    `${phase}, the held row moved in ${String(strayed.length)} of ${String(down.landings.length)} later pages landing below the reader and the rests after them`,
  );
};

/**
 * Scrolls down from the conversation's start to the later page that waits, opens a line in view as
 * that page lands (`when`, as `openAsPageLands` says), and reads on down to the live end.
 */
const openWhileLanding = async (page, when) => {
  await open(page);
  const up = await scrollUp(page);
  assert.equal(
    up.fromStart,
    0,
    `the reader did not reach the start: ${JSON.stringify(up.fromStart)}`,
  );
  await reconnect(page);
  await page.evaluate(() => globalThis.__layout.earlierHoldLater());
  const found = { strays: [], rests: [] };
  let steps = 0;
  for (; steps < STEPS; steps += 1) {
    note(steps, await turn(page, -STEP_PX), found);
    if (await page.evaluate(() => globalThis.__layout.earlierLaterAsked())) break;
  }
  assert.ok(steps < STEPS, "no later page was asked for while the reader scrolled down");
  // The list asks for the page a viewport and a half before the window's end, where the working
  // agent's replies stand, and a reply holds no line to open: the reader turns back up while the
  // page waits until a closed line stands wholly in view (pli_750bd8c7).
  for (; steps < STEPS && !(await closedLineInView(page)); steps += 1)
    note(steps, await turn(page, STEP_PX), found);
  assert.ok(steps < STEPS, "no closed line came into view while the later page waited");
  const opened = await openAsPageLands(page, when);
  assert.ok(
    opened?.landed === true && opened.moved && opened.expanded === "true",
    `no line opened as a later page landed: ${JSON.stringify(opened)}`,
  );
  for (const [what, moved] of [
    ["opened line", opened.lineMoved],
    ["bottom of the opened line's row", opened.bottomMoved],
  ])
    assert.ok(
      moved !== null && Math.abs(moved) < STILL_PX,
      `the ${what} moved ${String(moved)} px as a later page landed below it: ${JSON.stringify(opened.probe)}`,
    );
  assert.deepEqual(
    found.strays.slice(0, 12),
    [],
    `scrolling down to the held page, the held row strayed from the scroll in ${String(found.strays.length)} of ${String(steps)} steps`,
  );
  readDown(`after the line opened (${when})`, await scrollDown(page, { open: false }));
};

/** The checks; each opens the layout page itself. */
export const landingChecks = {
  "a reader who drags the scroll bar up and wheels down, resting after each later page, sees no row move at a landing or a rest":
    async (page) => {
      await open(page);
      const drag = await dragUp(page);
      assert.equal(drag.fromStart, 0, `the drag did not reach the start: ${JSON.stringify(drag)}`);
      await reconnect(page);
      readDown("after a drag up", await scrollDown(page, { open: false, rest: true }));
    },
  "a later page that lands while a line the reader opened moves keeps the line's row, and no later landing moves a row":
    (page) => openWhileLanding(page, "moving"),
  "a later page that lands in the frame a line's space settled, before the view judged it, keeps the line's row":
    (page) => openWhileLanding(page, "settled"),
  // At the list's end, where its scroll position is zero, the browser keeps no reader's place, so a
  // window that ends before the live end keeps room below its last row (pli_39f42f88). Without the
  // room this reader rests at that end, and the page moves their rows by all it adds.
  "a reader who rests at the last row of a window that ends before the live end sees no row move as the later page lands":
    async (page) => {
      await open(page);
      const up = await scrollUp(page);
      assert.equal(
        up.fromStart,
        0,
        `the reader did not reach the start: ${JSON.stringify(up.fromStart)}`,
      );
      await reconnect(page);
      const found = { strays: [], rests: [] };
      const landing = await landAtWindowEnd(page, found);
      assert.ok(
        landing.rowMoved !== null && Math.abs(landing.rowMoved) < STILL_PX,
        `the row the reader rested on moved ${String(landing.rowMoved)} px as a later page landed, ${String(landing.fromEnd)} px from the list's end`,
      );
      assert.deepEqual(
        found.strays.slice(0, 12),
        [],
        `scrolling down to the window's last row, the held row strayed from the scroll in ${String(found.strays.length)} of ${String(found.steps)} steps`,
      );
    },
  // The page that brings the window to the live end lands under a reader resting at the end of the
  // loaded rows as every page before it: judged by the window that page brought, the list counted
  // this reader as following the live end, and the page moved their row by its height (439.9 px in
  // a local probe at 1a87e205a; here the row left the view at the third of 3 landings; pli_1cdc17b6).
  "a reader who rests at the last row of each window until the live end sees no row move as each later page lands":
    async (page) => {
      await open(page);
      await reconnect(page);
      const found = { strays: [], rests: [] };
      const landings = [];
      for (let pages = 0; pages < PAGES; pages += 1) {
        const landing = await landAtWindowEnd(page, found);
        landings.push({
          ...landing,
          liveEnd: await page.evaluate(() => globalThis.__layout.earlierHoldsLiveEnd()),
        });
        if (landings.at(-1).liveEnd) break;
      }
      assert.ok(
        landings.at(-1).liveEnd,
        `the window did not reach the live end in ${String(PAGES)} later pages: ${JSON.stringify(landings)}`,
      );
      const moved = landings.filter(
        (landing) => landing.rowMoved === null || Math.abs(landing.rowMoved) >= STILL_PX,
      );
      assert.deepEqual(
        moved,
        [],
        `the row the reader rested on moved in ${String(moved.length)} of ${String(landings.length)} later pages landing`,
      );
      assert.deepEqual(
        found.strays.slice(0, 12),
        [],
        `scrolling down to each window's last row, the held row strayed from the scroll in ${String(found.strays.length)} of ${String(found.steps)} steps`,
      );
    },
};
