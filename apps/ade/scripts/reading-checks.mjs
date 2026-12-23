// The reading checks in the main area harness: a reader wheels up from the live end through a
// history whose earlier pages land late, without a pause, to its first row. A row in view only comes
// down, by what was wheeled. The list of `aa642a150` measured a landed page's rows one by one as the
// reader came to them; each was shorter than its estimate, WebKit takes no correction while the wheel
// runs, and their sum was written at the top, so the rows went back up (pli_68ce27a5).
/* global document, IntersectionObserver, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** The rows in the flow of the view; one laid aside to be measured is not seen. */
const ROWS = '[role="log"] [data-index]:not([data-aside])';
/** The app's own font, and one whose lines break elsewhere, so no estimate fits both. */
const FONTS = { "the app's font": null, Verdana: "Verdana" };
/**
 * The history's pages, and how many of them the list opens with. The reader wheels once the list
 * rests, so the opening's rows are measured (`measure-above.ts`).
 */
const READINGS = {
  "through pages that land late": { pages: 3, loaded: 1 },
  // A row shorter than the room above the first one, where a reader at the top waits for the page.
  "through late pages that end with a short reply": { pages: 3, loaded: 1, closing: "Done." },
  "through a full window": { pages: 6, loaded: 6 },
};
/** How long after the list asks for a page it lands, in ms. */
const LATE_MS = 400;
/** The messages of the conversation the history replaces. */
const SHOWN_FIRST = 100;
/** One wheel event, about one a frame, and the most of them the history can take. */
const WHEEL_PX = 240;
const WHEEL_GAP_MS = 12;
const WHEELS_MOST = 1000;
/** How long rows are followed after the last wheel event, in ms: past the virtualizer's wait. */
const FOLLOWED_MS = 500;
/** How far a row may go back up, in px: a scroll rests on whole pixels. */
const BACK_TOLERANCE = 1;

/** Follows where each row is painted, frame by frame, and keeps each move against the wheel. */
const followRows = (page) =>
  page.evaluate((rows) => {
    const seen = { back: [], frames: 0 };
    globalThis.__readSeen = seen;
    let before = new Map();
    const follow = () => {
      const observer = new IntersectionObserver((entries) => {
        observer.disconnect();
        const now = new Map(
          entries
            // A row the list let go of in this frame has no box.
            .filter(({ boundingClientRect }) => boundingClientRect.height > 0)
            .map(({ target, boundingClientRect }) => [target, boundingClientRect.top]),
        );
        const moves = [...now]
          .filter(([row]) => before.has(row))
          .map(([row, top]) => top - before.get(row));
        const back = -Math.min(0, ...moves);
        if (back > 0) seen.back.push(back);
        before = now;
        seen.frames += 1;
        requestAnimationFrame(follow);
      });
      for (const row of document.querySelectorAll(rows)) observer.observe(row);
    };
    requestAnimationFrame(follow);
  }, ROWS);

/** Whether every page has landed and the view stands at the list's top. */
const standsAtStart = (page) =>
  page.evaluate(
    () =>
      globalThis.__mainArea.readWhole() && document.querySelector('[role="log"]').scrollTop === 0,
  );

/** The reading checks, each reading in each font; `settle` waits for the page to rest. */
export function readingChecks(settle) {
  return Object.entries(READINGS).flatMap(([reading, { pages, loaded, closing }]) =>
    Object.entries(FONTS).map(([name, family]) => [
      `rows never go back up while a reader wheels up ${reading}, in ${name}`,
      async (page) => {
        if (family !== null)
          await page.addStyleTag({ content: `* { font-family: ${family} !important; }` });
        await page.evaluate((shown) => globalThis.__mainArea.show(shown, "light"), SHOWN_FIRST);
        await settle(page);
        await page.locator('[role="log"]').hover();
        await page.evaluate(
          (history) => globalThis.__mainArea.readBack(...history),
          [pages, LATE_MS, loaded, closing],
        );
        await settle(page);
        await followRows(page);
        let wheels = 0;
        let reached = false;
        while (wheels < WHEELS_MOST && !reached) {
          await page.mouse.wheel(0, -WHEEL_PX);
          await page.waitForTimeout(WHEEL_GAP_MS);
          wheels += 1;
          reached = await standsAtStart(page);
        }
        await page.waitForTimeout(FOLLOWED_MS);
        assert.ok(reached, `the reader is not at the start after ${wheels} wheels`);
        const { back, frames } = await page.evaluate(() => globalThis.__readSeen);
        const far = back.filter((px) => px > BACK_TOLERANCE);
        assert.equal(
          far.length,
          0,
          `rows went back up ${far.length} times in ${frames} frames: ${far.map((px) => px.toFixed(1)).join(", ")} px`,
        );
      },
    ]),
  );
}
