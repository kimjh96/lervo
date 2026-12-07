// The layout check's lines opened in place (ADE motion, "Disclosure"; pli_7de46136). A tool line
// the person opens or closes stays where it stands while its details open or close below it, at
// the live end as in the middle of the conversation. On 0.93.0 a line opened at the live end slid
// up by its details' height over the opening, since `@tanstack/virtual-core`, with the list
// anchored to its end and within `scrollEndThreshold` of it, scrolls by the list's growth on every
// measured size; `follow-latest.ts` turns that threshold off until the toggled space settles. Each
// check reads the line's top in every frame from the press until the space has long settled.
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** Longer than `enter` and `leave` together, so a late move of the line still counts. */
const WATCH_MS = 650;
/** How far a line may move in a frame and still read as standing still: subpixel rounding. */
const STILL_PX = 1;

/**
 * Presses the tool line `which` ("last" or "middle" of those fully shown, or "same" as before),
 * after scrolling the list to `where` ("end" or "middle"), and reads every frame until
 * `WATCH_MS` has passed: the line's top, the height of the space under it, and how far the list
 * is from its end.
 */
const press = (page, where, which) =>
  page.evaluate(
    async ({ where, which, watch }) => {
      const log = document.querySelector('[role="log"]');
      let scroller = log;
      while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
        scroller = scroller.parentElement;
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      if (where === "middle") {
        scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) / 2;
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
      const toEnd = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      const before = { top: button.getBoundingClientRect().top, space: space(), toEnd: toEnd() };
      const frames = [];
      const started = performance.now();
      button.click();
      while (performance.now() - started < watch) {
        await frame();
        frames.push({ top: button.getBoundingClientRect().top, space: space() });
      }
      return { before, frames, expanded: button.getAttribute("aria-expanded") };
    },
    { where, which, watch: WATCH_MS },
  );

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
};
