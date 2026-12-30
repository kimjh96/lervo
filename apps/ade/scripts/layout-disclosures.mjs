// The layout check's disclosures (ADE motion, "Disclosure"; pli_eea2a672). Everything that opens in
// place moves alike: the caret turns the same way, and the caret, the space, and the content's fade
// start together and run on one clock and one curve, and nothing inside the opened content plays a
// motion of its own. Until 2026-12-31 each view put these together itself: the project list's and
// the footer's carets turned up while a line's turned down, and a notice's code waited out its
// dwell before it closed. The scene presses every one of them, holds each motion in the frame after the
// one that starts it, and seeks all to the same moments, so no frame timing decides the comparison.
// A motion that starts late is missing from that frame, and one with a delay differs in its timing.
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** The views, the first of which the others are compared with. */
const NAMES = ["tool", "projects", "failure", "notice", "held", "footer", "unsure"];
/** Shows its beginning while closed, so its details stay mounted and only their height moves. */
const FOLDS = new Set(["unsure"]);
/** The moments compared, in ms from each motion's start: both ends and between. */
const MOMENTS = [0, 25, 50, 100, 150, 199];
/** How far a space's progress or a fade's opacity may differ: rounding to whole pixels. */
const CLOSE = 0.03;
/** How far a caret's angle may differ, in degrees. */
const CLOSE_DEGREES = 1;
/**
 * Longer than `enter` and `leave`, so every motion has ended, and far shorter than
 * `motion.duration.dwell`: what a person opened closes at their press, however soon.
 */
const SETTLED_MS = 300;
/** What the scene does to each view, and whether it is open after. */
const PRESSES = [
  ["opening", true],
  ["closing", false],
  ["opening again", true],
];
/** How many frames a view may take to answer: the project list asks its module after the press. */
const ANSWER_FRAMES = { projects: 30 };
/** How many frames the page is watched after the press for a motion that starts inside late. */
const WATCHED_FRAMES = 12;

/** Presses one view and reads its motions; see the top of this file. */
const toggle = (page, name) =>
  page.evaluate(
    async ({ name, frames, moments, watched }) => {
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      const box = document.querySelector(`[data-disclosure="${name}"]`);
      const control = box.querySelector("[aria-expanded]");
      const caret = control.querySelector("[data-disclosure-caret]");
      const running = () => box.getAnimations({ subtree: true });
      // The space is always a script's motion, never a stylesheet's.
      const movesHeight = (animation) =>
        animation.transitionProperty === undefined &&
        animation.animationName === undefined &&
        animation.effect.getKeyframes().some((key) => "height" in key);
      // The place that opens follows the control, or what holds it, and is no part of either.
      const placeOf = () => {
        const all = running()
          .filter(movesHeight)
          .map((animation) => animation.effect.target)
          .filter(
            (target) =>
              (control.compareDocumentPosition(target) & 4) !== 0 && !target.contains(control),
          );
        return all.find(
          (target) => !all.some((other) => other !== target && other.contains(target)),
        );
      };
      control.click();
      let place;
      for (let wait = 0; wait < frames && place === undefined; wait += 1) {
        await frame();
        place = placeOf();
      }
      // A motion is held until its first frame shows (ADE motion, "Every motion starts on its first
      // frame"); Playwright's WebKit ended the page when one was paused in that very frame.
      await frame();
      const animations = running();
      for (const animation of animations) animation.pause();
      const layer = place?.querySelector(":scope > [data-layer]") ?? null;
      const partOf = (animation) => {
        const { target } = animation.effect;
        if (target === caret) return "caret";
        if (target === place) return "space";
        if (target === layer) return "fade";
        return place?.contains(target) === true ? "inside" : "around";
      };
      const parts = { caret: [], space: [], fade: [], inside: [], around: [] };
      for (const animation of animations) parts[partOf(animation)].push(animation);
      const angle = () => {
        const matrix = getComputedStyle(caret).transform;
        if (matrix === "none") return 0;
        const [a, b] = matrix
          .slice(matrix.indexOf("(") + 1)
          .split(",")
          .map(Number);
        return Math.round((Math.atan2(b, a) * 180) / Math.PI);
      };
      const ends = parts.space[0]?.effect
        .getKeyframes()
        .map((key) => Number.parseFloat(key.height));
      const samples = moments.map((moment) => {
        for (const animation of animations) animation.currentTime = moment;
        return {
          caret: angle(),
          space:
            ends === undefined
              ? null
              : (Number.parseFloat(getComputedStyle(place).height) - ends[0]) /
                (ends.at(-1) - ends[0]),
          fade: layer === null ? null : Number(getComputedStyle(layer).opacity),
        };
      });
      const late = new Set();
      for (let count = 0; count < watched; count += 1) {
        await frame();
        for (const animation of running())
          if (!animations.includes(animation)) late.add(partOf(animation));
      }
      const timing = (animation) => {
        const { delay, duration } = animation.effect.getComputedTiming();
        return { delay, duration };
      };
      const result = {
        expanded: control.getAttribute("aria-expanded"),
        timings: Object.fromEntries(
          ["caret", "space", "fade"].map((part) => [part, parts[part].map(timing)]),
        ),
        inside: parts.inside.length,
        late: [...late],
        samples,
      };
      for (const animation of animations) animation.play();
      return result;
    },
    { name, frames: ANSWER_FRAMES[name] ?? 1, moments: MOMENTS, watched: WATCHED_FRAMES },
  );

/** Asserts that a view moved as the first one did, and that each part moved once, together. */
const assertAlike = (phase, name, read, first, opened) => {
  const at = `${phase} the ${name}`;
  assert.equal(read.expanded, String(opened), `${at}: it did not toggle`);
  const parts = FOLDS.has(name) ? ["caret", "space"] : ["caret", "space", "fade"];
  for (const part of parts)
    assert.equal(
      read.timings[part].length,
      1,
      `${at}: the ${part} started ${String(read.timings[part].length)} motions in the first frame`,
    );
  assert.equal(read.inside, 0, `${at}: what it opens played motions of its own`);
  assert.deepEqual(
    read.late.filter((part) => part !== "around"),
    [],
    `${at}: a motion started after the first frame`,
  );
  for (const part of parts)
    assert.deepEqual(read.timings[part], first.timings.space, `${at}: the ${part}'s clock differs`);
  // Toward the line's end while closed, and down to what is open.
  const [from, to] = [read.samples[0].caret, read.samples.at(-1).caret];
  assert.ok(
    Math.abs(from - (opened ? -90 : 0)) <= CLOSE_DEGREES &&
      Math.abs(to - (opened ? 0 : -90)) <= CLOSE_DEGREES,
    `${at}: the caret turned from ${String(from)}° to ${String(to)}°`,
  );
  MOMENTS.forEach((moment, index) => {
    const [mine, its] = [read.samples[index], first.samples[index]];
    assert.ok(
      Math.abs(mine.caret - its.caret) <= CLOSE_DEGREES,
      `${at} at ${String(moment)} ms: the caret stands at ${String(mine.caret)}°, not ${String(its.caret)}°`,
    );
    for (const part of parts.slice(1))
      assert.ok(
        Math.abs(mine[part] - its[part]) <= CLOSE,
        `${at} at ${String(moment)} ms: the ${part} is ${mine[part].toFixed(2)}, not ${its[part].toFixed(2)}`,
      );
  });
};

/** The checks; each opens the layout page itself. */
export const disclosureChecks = {
  "everything that opens in place opens and closes alike": async (page) => {
    await page.evaluate(() => globalThis.__layout.disclosures());
    // Pointing at the project list's row loads its list, as in the app.
    await page.hover('[data-disclosure="projects"] [aria-expanded]');
    await page.waitForTimeout(SETTLED_MS);
    let first = null;
    for (const name of NAMES) {
      const reads = {};
      for (const [phase, opened] of PRESSES) {
        const read = await toggle(page, name);
        await page.waitForTimeout(SETTLED_MS);
        reads[phase] = read;
        assertAlike(phase, name, read, first?.[phase] ?? read, opened);
      }
      first ??= reads;
    }
  },
};
