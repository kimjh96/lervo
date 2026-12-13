// The layout check's two disclosures (ADE motion, "Disclosure"; pli_d07508c0). The sidebar's project
// list and a tool line's details open and close in place, so they move alike: the caret turns the
// same way over the same clock, the space opens and closes on the same curve, the content fades on
// the same curve, and nothing inside the opened content plays a motion of its own. Until
// 2026-12-13 the switcher's caret pointed down and turned up, while every line's caret points to
// the line's end and turns down. The scene presses both, pauses every motion it starts as soon as
// it starts, and seeks each to the same moments, so no frame timing decides the comparison.
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** The moments compared, in ms from each motion's start: both ends and between. */
const MOMENTS = [0, 25, 50, 100, 150, 199];
/** How far a space's progress or a fade's opacity may differ: rounding to whole pixels. */
const CLOSE = 0.03;
/** How far a caret's angle may differ, in degrees. */
const CLOSE_DEGREES = 1;
/** Longer than `enter` and `leave`, so every motion has ended. */
const SETTLED_MS = 500;

/**
 * Presses both disclosures, pauses each motion they start as it starts, and reads each at
 * `MOMENTS`: the caret's angle, the space's progress from its start to its end, and the content's
 * opacity. Also names each motion played inside the content, and each kind's duration and easing.
 */
const toggleBoth = (page) =>
  page.evaluate(async (moments) => {
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    const parts = (name) => {
      const box = document.querySelector(`[data-disclosure="${name}"]`);
      const control = box.querySelector("[aria-expanded]");
      const owner = box.firstElementChild;
      let row = control;
      while (row.parentElement !== owner) row = row.parentElement;
      const place = row.nextElementSibling;
      const layer = place?.querySelector(":scope > [data-layer]") ?? null;
      return { box, control, caret: control.querySelector("[data-closed]"), place, layer };
    };
    const names = ["projects", "tool"];
    const pauseAll = () => {
      for (const name of names)
        for (const animation of parts(name).box.getAnimations({ subtree: true })) animation.pause();
    };
    for (const name of names) parts(name).control.click();
    pauseAll();
    // The switcher opens once its list's module answers, a few tasks after the press.
    for (let wait = 0; wait < 120; wait += 1) {
      await frame();
      pauseAll();
      const started = names.every((name) => {
        const { box, place } = parts(name);
        return (
          place !== null &&
          box
            .getAnimations({ subtree: true })
            .some((animation) => animation.effect.target === place)
        );
      });
      if (started) break;
    }
    const angle = (caret) => {
      const matrix = getComputedStyle(caret).transform;
      if (matrix === "none") return 0;
      const [a, b] = matrix
        .slice(matrix.indexOf("(") + 1)
        .split(",")
        .map(Number);
      return Math.round((Math.atan2(b, a) * 180) / Math.PI);
    };
    const read = (name) => {
      const { box, caret, place, layer } = parts(name);
      const animations = box.getAnimations({ subtree: true });
      const kind = (animation) => {
        const target = animation.effect.target;
        if (target === caret) return "caret";
        if (target === place) return "space";
        if (target === layer) return "fade";
        return layer !== null && layer.contains(target) ? "inside" : "around";
      };
      const timing = (animation) => {
        const { duration, easing } = animation.effect.getComputedTiming();
        return { duration, easing };
      };
      const byKind = {};
      for (const animation of animations) (byKind[kind(animation)] ??= []).push(animation);
      const space = byKind.space?.[0];
      const ends = space?.effect.getKeyframes().map((key) => Number.parseFloat(key.height));
      const samples = moments.map((moment) => {
        for (const animation of animations) animation.currentTime = moment;
        const height = place === null ? 0 : place.getBoundingClientRect().height;
        return {
          caret: angle(caret),
          space: ends === undefined ? null : (height - ends[0]) / (ends.at(-1) - ends[0]),
          fade: layer === null ? null : Number(getComputedStyle(layer).opacity),
        };
      });
      return {
        timings: Object.fromEntries(
          ["caret", "space", "fade"].map((part) => [part, byKind[part]?.map(timing) ?? []]),
        ),
        inside: (byKind.inside ?? []).map((animation) => {
          const target = animation.effect.target;
          const moved = Object.keys(animation.effect.getKeyframes()[0] ?? {}).filter(
            (key) => !["composite", "easing", "offset", "computedOffset"].includes(key),
          );
          return `${target.tagName.toLowerCase()} ${moved.join(" ")}`;
        }),
        samples,
        expanded: parts(name).control.getAttribute("aria-expanded"),
      };
    };
    const result = { projects: read("projects"), tool: read("tool") };
    for (const name of names)
      for (const animation of parts(name).box.getAnimations({ subtree: true })) animation.play();
    return result;
  }, MOMENTS);

/** Asserts the switcher's list moved exactly as the tool line's details did. */
const assertAlike = (phase, { projects, tool }, opened) => {
  for (const [name, read] of Object.entries({ projects, tool })) {
    assert.equal(read.expanded, String(opened), `${phase}: the ${name} disclosure did not toggle`);
    for (const part of ["caret", "space", "fade"])
      assert.equal(read.timings[part].length, 1, `${phase}: the ${name} ${part} played no motion`);
    assert.deepEqual(read.inside, [], `${phase}: the ${name} content played its own motions`);
  }
  assert.deepEqual(projects.timings, tool.timings, `${phase}: the clocks differ`);
  MOMENTS.forEach((moment, index) => {
    const [mine, theirs] = [projects.samples[index], tool.samples[index]];
    const at = `${phase} at ${String(moment)} ms`;
    assert.ok(
      Math.abs(mine.caret - theirs.caret) <= CLOSE_DEGREES,
      `${at}: the switcher's caret stands at ${String(mine.caret)}°, a line's at ${String(theirs.caret)}°`,
    );
    for (const part of ["space", "fade"])
      assert.ok(
        Math.abs(mine[part] - theirs[part]) <= CLOSE,
        `${at}: the list's ${part} is ${mine[part].toFixed(2)}, the details' ${theirs[part].toFixed(2)}`,
      );
  });
};

/** The checks; each opens the layout page itself. */
export const disclosureChecks = {
  "the project list opens and closes as a tool line's details do": async (page) => {
    await page.evaluate(() => globalThis.__layout.disclosures());
    // Pointing at the switcher loads its list's module, as in the app.
    await page.hover('[data-disclosure="projects"] [aria-expanded]');
    await page.waitForTimeout(SETTLED_MS);
    assertAlike("opening", await toggleBoth(page), true);
    await page.waitForTimeout(SETTLED_MS);
    assertAlike("closing", await toggleBoth(page), false);
  },
};
