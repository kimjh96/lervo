// The layout check's lines opened in place (ADE motion, "Disclosure"; pli_7de46136). A tool line
// the person opens or closes stays where it stands while its details open or close below it, at
// the live end as in the middle of the conversation. On 0.93.0 a line opened at the live end slid
// up by its details' height over the opening. The list lays out from its end, so a space opening
// in view moves everything above it, the line too; `toggled-lines.ts` undoes how far the layout
// moved the space's top edge until the space settles, its final height included (pli_39f42f88), and
// leaves the reader's own scroll during it alone (Bora on #1678). Each check reads the line's top in
// every painted frame from the press until the space has long settled.
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** Longer than `enter` and `leave` together, so a late move of the line still counts. */
const WATCH_MS = 650;
/** How far a line may move in a frame and still read as standing still: subpixel rounding. */
const STILL_PX = 1;

/** The frame after the press at which a reply arrives, while the line's space still moves. */
const APPEND_FRAME = 3;
/** How far the reader scrolls up at `APPEND_FRAME` while the line's space still moves. */
const READER_STEP_PX = 120;

/**
 * Presses the tool line `which` ("last" or "middle" of those fully shown, or "same" as before),
 * after scrolling the list to `where` ("end" or "middle"), and reads every frame until
 * `WATCH_MS` has passed: the line's top, the height of the space under it, and how far the list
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
      // A list that lays out from its end scrolls up from zero, its end's position, to below zero.
      const reversed = getComputedStyle(scroller).flexDirection === "column-reverse";
      if (where === "middle") {
        scroller.scrollTop =
          ((reversed ? -1 : 1) * (scroller.scrollHeight - scroller.clientHeight)) / 2;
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
      const space = () => button.parentElement.children[1]?.getBoundingClientRect().height ?? 0;
      const toEnd = () =>
        reversed
          ? -scroller.scrollTop
          : scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      const before = { top: button.getBoundingClientRect().top, space: space(), toEnd: toEnd() };
      const frames = [];
      const started = performance.now();
      button.click();
      while (performance.now() - started < watch) {
        await frame();
        if (append && frames.length === appendFrame) globalThis.__layout.followingAppend();
        if (step > 0 && frames.length === appendFrame) scroller.scrollTop -= step;
        // A frame's animations advance before its frame callbacks, and the view keeps the line
        // in place only after layout, before the paint: the read waits for the painted frame, or
        // it saw a space that grew in that frame before the view kept the line.
        await new Promise((done) => setTimeout(done));
        frames.push({ top: button.getBoundingClientRect().top, space: space() });
      }
      const expanded = button.getAttribute("aria-expanded");
      return { before, frames, expanded, toEnd: toEnd() };
    },
    { where, which, watch: WATCH_MS, append, appendFrame: APPEND_FRAME, step },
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
    return getComputedStyle(scroller).flexDirection === "column-reverse"
      ? -scroller.scrollTop
      : scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
  });

/** Scrolls the list to its end, where it follows again, and lets it settle. */
const returnToEnd = (page) =>
  page.evaluate(async () => {
    const log = document.querySelector('[role="log"]');
    let scroller = log;
    while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
      scroller = scroller.parentElement;
    scroller.scrollTop =
      getComputedStyle(scroller).flexDirection === "column-reverse" ? 0 : scroller.scrollHeight;
    for (let wait = 0; wait < 20; wait += 1)
      await new Promise((done) => requestAnimationFrame(done));
  });

/** Asserts the line stood still in every frame and its space moved as `expanded` says. */
const assertStill = (name, { before, frames, expanded }, opened) => {
  assert.equal(expanded, String(opened), `${name}: the line is not ${opened ? "open" : "closed"}`);
  const moved = frames.map(({ top }) => Math.abs(top - before.top));
  const worst = Math.max(...moved);
  assert.ok(
    worst < STILL_PX,
    `${name}: the line moved ${worst.toFixed(1)} px, frame by frame ${frames
      .map(({ top }) => top.toFixed(0))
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
  "a line opened or closed at the live end stays where it stands": async (page) => {
    await showConversation(page);
    const opening = await press(page, "end", "last");
    assert.ok(opening.before.toEnd < 4, `the list starts ${opening.before.toEnd} px from its end`);
    assertStill("opened at the end", opening, true);
    await page.waitForTimeout(300);
    assertStill("closed at the end", await press(page, "end", "same"), false);
  },

  "a line opened or closed in the middle stays where it stands": async (page) => {
    await showConversation(page);
    assertStill("opened in the middle", await press(page, "middle", "middle"), true);
    await page.waitForTimeout(300);
    assertStill("closed in the middle", await press(page, "stay", "same"), false);
  },

  // The reader may scroll while a line's space opens. The view undoes only the layout's move of
  // the space's edge, so their step stays: keeping the distance from the list's start wrote over it
  // at the space's next step (Bora on #1678).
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

  // A reply that arrives while a line's space moves grows the list at its end too. Only opened
  // details push the end away from the reader, so a line closed at the end keeps following, and
  // one opened there stops (Bora, pli_948dec14).
  "a reply that arrives while a line moves at the live end leaves following as the line says":
    async (page) => {
      await showConversation(page);
      const opening = await press(page, "end", "last", true);
      assert.equal(opening.expanded, "true", "the line did not open");
      assert.ok(opening.toEnd > 4, `opened at the end with a reply, the list kept its end`);
      const away = await appendAndRead(page);
      assert.ok(away > 4, `opened at the end, the list still followed a reply (${away} px)`);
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
