// The layout check's opening conversation (ADE design patterns, "Waiting"; pli_1b46098c). Once the
// first page is in, "Opening the conversation" starts leaving in that frame and its words never
// first appear after it. On 0.27.0 the wait's place dwelt 800 ms over the list, and words not yet
// shown appeared at 300 ms inside a wait that had already ended. Each check reads every frame from
// the mount until the wait has long gone.
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** Longer than the wait's delay, the dwell, and its leaving together. */
const WATCH_MS = 1500;
/** `motion.duration.leave`, and a few frames of a loaded runner beyond it. */
const GONE_MS = 200 + 120;

/**
 * Mounts a conversation whose first page arrives after `firstPageMs` and reads every frame: whether
 * the first page shows, whether the wait still stands, whether its words show, and whether its
 * place leaves.
 */
const watch = (page, firstPageMs) =>
  page.evaluate(
    async ({ firstPageMs, watchMs }) => {
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      const frames = [];
      const started = performance.now();
      globalThis.__layout.opening(firstPageMs);
      while (performance.now() - started < watchMs) {
        await frame();
        const scene = document.querySelector("[data-opening-scene]");
        const status = scene.querySelector('[role="status"]');
        const place = status?.closest("[data-layer]") ?? null;
        frames.push({
          at: Math.round(performance.now() - started),
          page: scene.querySelector("[data-first-page]") !== null,
          wait: status !== null,
          words: status?.querySelector("[data-layer]") != null,
          leaving: place?.hasAttribute("data-leaving") ?? false,
        });
      }
      return frames;
    },
    { firstPageMs, watchMs: WATCH_MS },
  );

/** Checks that the wait leaves with the first page, and returns whether its words showed before. */
async function opensAfter(page, firstPageMs) {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const frames = await watch(page, firstPageMs);
  const first = frames.findIndex((frame) => frame.page);
  assert.ok(first > 0, `the first page never showed (${firstPageMs} ms)`);
  const arrived = frames[first];
  assert.ok(
    !arrived.wait || arrived.leaving,
    `the wait stood whole in the first page's frame at ${arrived.at} ms (${firstPageMs} ms)`,
  );
  const before = frames.slice(0, first).some((frame) => frame.words);
  if (!before) {
    const late = frames.slice(first).find((frame) => frame.words);
    assert.equal(late, undefined, `the words first showed at ${late?.at} ms, after the page`);
  }
  const gone = frames.slice(first).find((frame) => !frame.wait);
  assert.ok(
    gone !== undefined && gone.at - arrived.at <= GONE_MS,
    `the wait stayed ${gone === undefined ? "to the end" : `${gone.at - arrived.at} ms`} over the page (${firstPageMs} ms)`,
  );
  return before;
}

export const openingChecks = {
  "a first page at 100 ms ends the wait before it says anything": async (page) => {
    assert.equal(await opensAfter(page, 100), false, "the words showed before the page");
  },

  "a first page at 250 ms ends the wait before its words show": async (page) => {
    assert.equal(await opensAfter(page, 250), false, "the words showed before the page");
  },

  "a first page at 500 ms ends the wait that said so in its frame": async (page) => {
    assert.equal(await opensAfter(page, 500), true, "the wait never said so before the page");
  },
};
