// The layout check's waits (ADE design patterns, "Waiting"; pli_1b46098c, pli_7a148077). Once the
// work a wait names ends, the wait starts leaving in that frame and its words never first appear
// after it, whoever renders the wait. On 0.27.0 a conversation's opening wait dwelt 800 ms over
// the list, and words not yet shown appeared at 300 ms inside a wait that had already ended; a
// sheet's wait, in a place that keeps the default dwell, did the same after the opening wait alone
// was fixed, and a wait that moved to its next step kept the ended step's words 730 ms
// (pli_9dcff51a). Each check reads every frame from the mount until the wait has long gone.
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** Longer than the wait's delay, the dwell, and its leaving together. */
const WATCH_MS = 1500;
/** `motion.duration.leave`, and a few frames of a loaded runner beyond it. */
const GONE_MS = 200 + 120;

/**
 * Mounts `scene`, whose work ends after `endsMs`, and reads every frame: whether the work has
 * ended, whether the wait still stands, whether its words show, and whether its place leaves.
 */
const watch = (page, scene, endsMs) =>
  page.evaluate(
    async ({ scene, endsMs, watchMs }) => {
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      const frames = [];
      const started = performance.now();
      globalThis.__layout[scene](endsMs);
      while (performance.now() - started < watchMs) {
        await frame();
        const root = document.querySelector("[data-wait-scene]");
        const status = root.querySelector('[role="status"]');
        const place = status?.closest("[data-layer]") ?? null;
        frames.push({
          at: Math.round(performance.now() - started),
          ended: root.querySelector("[data-ended]") !== null,
          wait: status !== null,
          words: status?.querySelector("[data-layer]") != null,
          leaving: place?.hasAttribute("data-leaving") ?? false,
        });
      }
      return frames;
    },
    { scene, endsMs, watchMs: WATCH_MS },
  );

/**
 * Checks that `scene`'s wait leaves with the end of its work, and returns whether its words showed
 * before.
 */
async function endsWith(page, scene, endsMs) {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const frames = await watch(page, scene, endsMs);
  const first = frames.findIndex((frame) => frame.ended);
  assert.ok(first > 0, `the work never ended (${scene}, ${endsMs} ms)`);
  const ended = frames[first];
  assert.ok(
    !ended.wait || ended.leaving,
    `the wait stood whole in the frame its work ended, at ${ended.at} ms (${scene}, ${endsMs} ms)`,
  );
  const before = frames.slice(0, first).some((frame) => frame.words);
  if (!before) {
    const late = frames.slice(first).find((frame) => frame.words);
    assert.equal(late, undefined, `the words first showed at ${late?.at} ms, after the work ended`);
  }
  const gone = frames.slice(first).find((frame) => !frame.wait);
  assert.ok(
    gone !== undefined && gone.at - ended.at <= GONE_MS,
    `the wait stayed ${gone === undefined ? "to the end" : `${gone.at - ended.at} ms`} after its work (${scene}, ${endsMs} ms)`,
  );
  return before;
}

/** Reads every frame of the wait in steps: whether its first step ended, and each step's words. */
const watchSteps = (page, stepMs) =>
  page.evaluate(
    async ({ stepMs, watchMs }) => {
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      const frames = [];
      const started = performance.now();
      globalThis.__layout.waitSteps(stepMs);
      const root = document.querySelector("[data-wait-scene]");
      const firstStep = root.getAttribute("data-first-step");
      while (performance.now() - started < watchMs) {
        await frame();
        const status = root.querySelector('[role="status"]');
        const words = [...(status?.querySelectorAll("[data-layer]") ?? [])].map((layer) => ({
          first: layer.textContent === firstStep,
          leaving: layer.hasAttribute("data-leaving"),
        }));
        frames.push({
          at: Math.round(performance.now() - started),
          ended: root.querySelector("[data-ended]") !== null,
          words,
        });
      }
      return frames;
    },
    { stepMs, watchMs: WATCH_MS },
  );

/**
 * Checks that the first step's words leave with the end of that step and never first appear after
 * it, and that the next step then says so; returns whether the first step's words showed before.
 */
async function stepEndsWith(page, stepMs) {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const frames = await watchSteps(page, stepMs);
  const first = frames.findIndex((frame) => frame.ended);
  assert.ok(first > 0, `the first step never ended (${stepMs} ms)`);
  const ended = frames[first];
  const after = frames.slice(first);
  const stands = after.find((frame) => frame.words.some((word) => word.first && !word.leaving));
  assert.equal(
    stands,
    undefined,
    `the first step's words stood whole at ${stands?.at} ms, after the step ended at ${ended.at} ms`,
  );
  const gone = after.find((frame) => !frame.words.some((word) => word.first));
  assert.ok(
    gone !== undefined && gone.at - ended.at <= GONE_MS,
    `the first step's words stayed ${gone === undefined ? "to the end" : `${gone.at - ended.at} ms`} after the step (${stepMs} ms)`,
  );
  const next = after.find((frame) => frame.words.some((word) => !word.first && !word.leaving));
  assert.ok(next !== undefined, `the next step never said so (${stepMs} ms)`);
  return frames.slice(0, first).some((frame) => frame.words.some((word) => word.first));
}

export const waitChecks = {
  "a first page at 100 ms ends the wait before it says anything": async (page) => {
    assert.equal(await endsWith(page, "opening", 100), false, "the words showed before the page");
  },

  "a first page at 250 ms ends the wait before its words show": async (page) => {
    assert.equal(await endsWith(page, "opening", 250), false, "the words showed before the page");
  },

  "a first page at 500 ms ends the wait that said so in its frame": async (page) => {
    assert.equal(await endsWith(page, "opening", 500), true, "the wait never said so before");
  },

  "a sheet's work ending at 250 ms ends its wait before its words show": async (page) => {
    assert.equal(await endsWith(page, "sheetWait", 250), false, "the words showed before the end");
  },

  "a sheet's work ending at 500 ms ends the wait that said so in its frame": async (page) => {
    assert.equal(await endsWith(page, "sheetWait", 500), true, "the wait never said so before");
  },

  "a first step ending at 250 ms never says so, and the next step does": async (page) => {
    assert.equal(await stepEndsWith(page, 250), false, "the first step said so before it ended");
  },

  "a first step ending at 600 ms gives its words to the next step in its frame": async (page) => {
    assert.equal(await stepEndsWith(page, 600), true, "the first step never said so before");
  },
};
