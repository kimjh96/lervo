// The layout check's lines opened in place (ADE motion, "Disclosure"; pli_7de46136). The list
// lays out from its top and writes no scroll for a row in view that changes size, and a line's
// details open under it, so the line the person presses stays where it was pressed: its details
// move only the rows below it. At the live end the view follows the end as the details open, so
// the line rises by the space they open and the end stays in view (pli_be4f02e3). Writing the
// scroll to keep the line's top moved the reader off their line in their own wheel (preview
// 04cceb846, 2026-12-17). Each check reads the line's top and its details' height in every painted
// frame from the press until the space has long settled.
/* global document, getComputedStyle, requestAnimationFrame, WheelEvent -- handed to the page */
import assert from "node:assert/strict";

/** Longer than `enter` and `leave` together, so a late move of the line still counts. */
const WATCH_MS = 650;
/** How far a line may move in a frame and still read as standing still: subpixel rounding. */
const STILL_PX = 1;

/** How far one wheel step scrolls the reader in `growAboveMiddle`, a short step of a real wheel. */
const WHEEL_STEP_PX = 60;
/** The frame after the press at which a reply arrives, while the line's space still moves. */
const APPEND_FRAME = 3;
/** How far the reader scrolls up at `APPEND_FRAME` while the line's space still moves. */
const READER_STEP_PX = 120;

/**
 * Presses the tool line `which` ("last" or "middle" of those fully shown, or "same" as before),
 * after scrolling the list to `where` ("end", "middle", or "top"), and reads every frame until
 * `WATCH_MS` has passed: the line's top, the height of the space above it, and how far the list
 * is from its end. With `append`, a reply arrives at the end while the space moves; with
 * `step`, the reader scrolls up by that many pixels then.
 */
const press = (page, where, which, append = false, step = 0) =>
  page.evaluate(
    async ({ where, which, watch, append, appendFrame, step }) => {
      const log = document.querySelector('[role="log"]');
      let scroller = log;
      while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
        scroller = scroller.parentElement;
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      if (where === "middle" || where === "top") {
        const far = scroller.scrollHeight - scroller.clientHeight;
        scroller.scrollTop = where === "top" ? 0 : far / 2;
        for (let wait = 0; wait < 20; wait += 1) await frame();
      }
      const view = scroller.getBoundingClientRect();
      const shown = [...log.querySelectorAll("[aria-expanded]")].filter((button) => {
        const box = button.getBoundingClientRect();
        return box.top > view.top && box.bottom < view.bottom;
      });
      const button =
        which === "same"
          ? globalThis.__pressed
          : which === "last"
            ? shown.at(-1)
            : shown[Math.floor(shown.length / 2)];
      globalThis.__pressed = button;
      // A line's details open under it, in the line's own box.
      const space = () => button.nextElementSibling?.getBoundingClientRect().height ?? 0;
      const toEnd = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      const before = { top: button.getBoundingClientRect().top, space: space(), toEnd: toEnd() };
      const frames = [];
      const started = performance.now();
      button.click();
      while (performance.now() - started < watch) {
        await frame();
        if (append && frames.length === appendFrame) globalThis.__layout.followingAppend();
        if (step > 0 && frames.length === appendFrame) scroller.scrollTop -= step;
        // A frame's animations advance before its frame callbacks, and layout places the rows
        // only after them, before the paint: the read waits for the painted frame, or it saw a
        // space that grew in that frame before the rows were placed.
        await new Promise((done) => setTimeout(done));
        frames.push({ top: button.getBoundingClientRect().top, space: space(), toEnd: toEnd() });
      }
      const expanded = button.getAttribute("aria-expanded");
      return { before, frames, expanded, toEnd: toEnd() };
    },
    { where, which, watch: WATCH_MS, append, appendFrame: APPEND_FRAME, step },
  );

/**
 * Scrolls the list up by more than a view in wheel steps, grows the reply nearest below the row at
 * the view's middle, where the reader reads, and reads that middle row's top in every painted frame
 * until `WATCH_MS` has passed, with how far the grown row grew and how far its top stood below the
 * middle.
 */
const growBelowMiddle = (page) =>
  page.evaluate(
    async ({ watch, step }) => {
      const log = document.querySelector('[role="log"]');
      let scroller = log;
      while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
        scroller = scroller.parentElement;
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      // The reader scrolls up in wheel steps, each move after its wheel event as a real wheel's:
      // a write alone is not the reader's scroll, and the list keeps following its live end (see
      // `layout-earlier.mjs`). The view chooses the row it keeps when the reader starts reading and
      // again when their scroll takes it out of view, from the rows mounted then: one jump chose it
      // from the rows mounted before the jump. The frames after the last step outlast the scroll's
      // rest, so the view keeps its row as at rest.
      const up = -1;
      const far = Math.min(
        scroller.scrollHeight - scroller.clientHeight,
        scroller.clientHeight * 1.2,
      );
      for (let moved = 0; moved < far; moved += step) {
        scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: up * step, bubbles: true }));
        scroller.scrollTop += up * step;
        await frame();
        await frame();
      }
      for (let wait = 0; wait < 20; wait += 1) await frame();
      const view = scroller.getBoundingClientRect();
      const middle = (view.top + view.bottom) / 2;
      const rows = [...scroller.querySelectorAll("[data-index]")].filter((row) => {
        const box = row.getBoundingClientRect();
        return box.bottom > view.top && box.top < view.bottom;
      });
      // The row at the middle is the one the reader reads: the list lays out from its top, so a row
      // below it that grows moves nothing above that row.
      const read = rows.find((row) => {
        const box = row.getBoundingClientRect();
        return box.top <= middle && box.bottom > middle;
      });
      if (read === undefined) return { found: false };
      const readBottom = read.getBoundingClientRect().bottom;
      // The reply nearest below the reader's row, inside the view.
      const grown = rows.find((row) => {
        const box = row.getBoundingClientRect();
        return (
          box.top >= readBottom && box.bottom < view.bottom && /Step \d+:/.test(row.textContent)
        );
      });
      if (grown === undefined) return { found: false };
      const reply = Number(/Step (\d+):/.exec(grown.textContent)[1]);
      const height = grown.getBoundingClientRect().height;
      const before = read.getBoundingClientRect().top;
      const frames = [];
      const started = performance.now();
      globalThis.__layout.followingGrow(`a${String(reply - 1)}`);
      while (performance.now() - started < watch) {
        await frame();
        // The read waits for the painted frame, after the view kept its row (see `press`).
        await new Promise((done) => setTimeout(done));
        frames.push(read.isConnected ? read.getBoundingClientRect().top : Number.NaN);
      }
      const below = grown.getBoundingClientRect().top - middle;
      return {
        found: true,
        before,
        frames,
        grew: grown.getBoundingClientRect().height - height,
        below,
      };
    },
    { watch: WATCH_MS, step: WHEEL_STEP_PX },
  );

/** Adds a reply at the end and returns how far the list is from its end once it settles. */
const appendAndRead = (page) =>
  page.evaluate(async () => {
    const log = document.querySelector('[role="log"]');
    let scroller = log;
    while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
      scroller = scroller.parentElement;
    globalThis.__layout.followingAppend();
    for (let wait = 0; wait < 20; wait += 1)
      await new Promise((done) => requestAnimationFrame(done));
    return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
  });

/** Scrolls the list to its end, where it follows again, and lets it settle. */
const returnToEnd = (page) =>
  page.evaluate(async () => {
    const log = document.querySelector('[role="log"]');
    let scroller = log;
    while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
      scroller = scroller.parentElement;
    scroller.scrollTop = scroller.scrollHeight;
    for (let wait = 0; wait < 20; wait += 1)
      await new Promise((done) => requestAnimationFrame(done));
  });

/**
 * Asserts the line stood where it was pressed in every frame, while its details' space above it
 * moved as `expanded` says.
 */
const assertLineStays = (name, { before, frames, expanded }, opened) => {
  assert.equal(expanded, String(opened), `${name}: the line is not ${opened ? "open" : "closed"}`);
  const moved = frames.map(({ top }) => Math.abs(top - before.top));
  const worst = Math.max(...moved);
  assert.ok(
    worst < STILL_PX,
    `${name}: the line moved ${worst.toFixed(1)} px, frame by frame ${frames
      .map(({ top, space }) => `${top.toFixed(0)} under ${space.toFixed(0)}`)
      .join(", ")}`,
  );
  const last = frames.at(-1).space;
  if (opened) assert.ok(last > before.space + 20, `${name}: its details opened to ${last} px`);
  else assert.ok(last < before.space - 20, `${name}: its details closed to ${last} px`);
};

/**
 * Asserts the list stood at its end in every frame while the line pressed there opened or closed,
 * and the line rose or fell by the space its details opened or closed: the view follows the end, so
 * the space moves the line, never the end.
 */
const assertEndFollows = (name, { before, frames, expanded }, opened) => {
  assert.equal(expanded, String(opened), `${name}: the line is not ${opened ? "open" : "closed"}`);
  const off = frames.map(({ top, space }) => Math.abs(top + space - before.space - before.top));
  const worst = Math.max(...off);
  const far = Math.max(...frames.map(({ toEnd }) => toEnd));
  assert.ok(
    worst < STILL_PX && far <= 4,
    `${name}: the line stood ${worst.toFixed(1)} px off its space and the list ${far.toFixed(1)} px from its end, frame by frame ${frames
      .map(
        ({ top, space, toEnd }) =>
          `${top.toFixed(0)} over ${space.toFixed(0)} at ${toEnd.toFixed(0)}`,
      )
      .join(", ")}`,
  );
  const last = frames.at(-1).space;
  if (opened) assert.ok(last > before.space + 20, `${name}: its details opened to ${last} px`);
  else assert.ok(last < before.space - 20, `${name}: its details closed to ${last} px`);
};

const showConversation = async (page) => {
  await page.evaluate(() => globalThis.__layout.following());
  await page.waitForSelector('[role="log"] [aria-expanded]');
  await page.waitForTimeout(800);
};

/** The checks; each opens the layout page itself. */
export const followingChecks = {
  "a line opened or closed at the live end keeps the end in view": async (page) => {
    await showConversation(page);
    const opening = await press(page, "end", "last");
    assert.ok(opening.before.toEnd < 4, `the list starts ${opening.before.toEnd} px from its end`);
    assertEndFollows("opened at the end", opening, true);
    await page.waitForTimeout(300);
    assertEndFollows("closed at the end", await press(page, "end", "same"), false);
  },

  "a line opened or closed in the middle stays where it was pressed": async (page) => {
    await showConversation(page);
    assertLineStays("opened in the middle", await press(page, "middle", "middle"), true);
    await page.waitForTimeout(300);
    assertLineStays("closed in the middle", await press(page, "stay", "same"), false);
  },

  // At the top of the loaded rows an end anchor moved the pressed line by the details' height,
  // 264 px in a 900 px view, when the list counted from the live end (Orin on #1876 at c3e464181).
  "a line opened or closed at the top of the loaded rows stays where it was pressed": async (
    page,
  ) => {
    await showConversation(page);
    assertLineStays("opened at the top", await press(page, "top", "last"), true);
    await page.waitForTimeout(300);
    assertLineStays("closed at the top", await press(page, "stay", "same"), false);
  },

  // The reader may scroll while a line's space opens. The list writes nothing for a row in view, so
  // their step stays whole: a write that kept the line wrote over the step (Bora on #1678).
  "a reader who scrolls while a line opens keeps their step": async (page) => {
    await showConversation(page);
    const { before, frames, expanded } = await press(
      page,
      "middle",
      "middle",
      false,
      READER_STEP_PX,
    );
    assert.equal(expanded, "true", "the line did not open");
    const after = frames.slice(APPEND_FRAME + 1);
    const off = after.map(({ top }) => Math.abs(top - (before.top + READER_STEP_PX)));
    const worst = Math.max(...off);
    assert.ok(
      worst < STILL_PX,
      `the reader's ${READER_STEP_PX} px step was off by ${worst.toFixed(1)} px, frame by frame ${frames
        .map(({ top }) => top.toFixed(0))
        .join(", ")}`,
    );
  },

  // The list lays out from its top, so a row that grows pushes only the rows below it, as a reply
  // the agent writes below a reader grows. The row the reader reads stays where it stands, with no
  // scroll write (pli_be4f02e3).
  "a row that grows below the reader's middle row leaves that row where it stands": async (
    page,
  ) => {
    await showConversation(page);
    const { found, before, frames, grew, below } = await growBelowMiddle(page);
    assert.ok(found, "no reply stands between the view's middle row and its bottom");
    assert.ok(grew > 40, `the reply grew only ${grew} px, its top ${below} px below the middle`);
    const moved = frames.map((top) => Math.abs(top - before));
    const worst = Math.max(...moved);
    assert.ok(
      worst < STILL_PX,
      `the middle row moved ${worst.toFixed(1)} px after a row above it grew ${grew.toFixed(0)} px, frame by frame ${frames
        .map((top) => top.toFixed(0))
        .join(", ")}`,
    );
  },

  // A reply that arrives while a line's space moves grows the list at its end too, so a line
  // opened or closed at the end keeps following (pli_3350f6cc).
  "a reply that arrives while a line moves at the live end keeps following": async (page) => {
    await showConversation(page);
    const opening = await press(page, "end", "last", true);
    assert.equal(opening.expanded, "true", "the line did not open");
    assert.ok(
      opening.toEnd <= 4,
      `opened at the end with a reply, the list is ${opening.toEnd} px from its end`,
    );
    const followed = await appendAndRead(page);
    assert.ok(followed <= 4, `opened at the end, the list stopped following (${followed} px)`);
    await returnToEnd(page);
    const closing = await press(page, "end", "same", true);
    assert.equal(closing.expanded, "false", "the line did not close");
    assert.ok(
      closing.toEnd <= 4,
      `closed at the end with a reply, the list is ${closing.toEnd} px from its end`,
    );
    const kept = await appendAndRead(page);
    assert.ok(kept <= 4, `closed at the end, the list stopped following (${kept} px)`);
  },
};
