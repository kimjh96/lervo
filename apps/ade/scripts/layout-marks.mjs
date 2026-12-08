// The layout check's marks that end on their own fades (ADE motion, "Coming and going" and "Moving
// a row"; pli_6e034340). The launch view, a pinned row, and the rows an unfold shows each fade
// while a mark holds the fade on: the launch view's element, a row's `data-arrived`, and its
// `data-revealed`. A mark taken off on an `enter` timer started at the change ran out while a late
// first frame still held the fade back, so the fade was cut: the launch view went from the screen
// mid-fade, and a pinned row showed whole before its fade ended. A pinned row also has to move at
// all: keyed by its id alone, the row left behind took the new key too, so no fade started and the
// pin scene fails with "no fade started". Each check makes the first frame
// late by blocking the page right after the change, alone and under a steady load, and fails when
// any of those fades ends cancelled instead of played out.
/* global document, getComputedStyle -- handed to the page */
import assert from "node:assert/strict";

/** How late the first frame comes, as a part of `enter`. */
const LATE = [0, 0.6];

/**
 * Makes `change` in the page, then blocks the page for `late` of `enter` before the first frame,
 * optionally under a load that takes most of every frame, and reads how each fade named in `names`
 * ended: "finished" once played out, "cancelled" once cut. With `gone`, it also waits until the
 * element it names has left the document.
 */
const ending = (page, { change, names, late, load, gone }) =>
  page.evaluate(
    async ({ change, names, late, load, gone }) => {
      const busy = (ms) => {
        const end = performance.now() + ms;
        while (performance.now() < end);
      };
      const enter = Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--motion-duration-enter"),
      );
      const loading = load ? setInterval(() => busy(12), 16) : null;
      const [call, ...arguments_] = change;
      globalThis.__layout[call](...arguments_);
      const fades = document
        .getAnimations()
        .filter((animation) => names.includes(animation.animationName));
      busy(enter * late);
      const endings = await Promise.allSettled(fades.map((fade) => fade.finished));
      const started = performance.now();
      while (gone !== null && document.querySelector(gone) !== null) {
        if (performance.now() - started > 4 * enter) break;
        await new Promise((next) => globalThis.requestAnimationFrame(next));
      }
      if (loading !== null) clearInterval(loading);
      return {
        endings: endings.map((result) =>
          result.status === "fulfilled" ? "finished" : "cancelled",
        ),
        left: gone === null || document.querySelector(gone) === null,
      };
    },
    { change, names, late, load, gone: gone ?? null },
  );

/** Plays `scene` at every lateness, with and without load, on a fresh list each time. */
const everyLateness = async (page, scene) => {
  for (const late of LATE)
    for (const load of [false, true]) {
      await page.evaluate(() => globalThis.__layout.marks());
      await page.waitForTimeout(600);
      const { endings, left } = await ending(page, { ...scene, late, load });
      const at = `with the first frame ${late} of enter late${load ? " under load" : ""}`;
      assert.ok(endings.length > 0, `no fade started ${at}`);
      assert.deepEqual(
        endings.filter((end) => end !== "finished"),
        [],
        `a fade was cut ${at}: ${endings.join(", ")}`,
      );
      assert.ok(left, `the element stayed ${at}`);
    }
};

/** The checks; each opens the layout page itself. */
export const marksChecks = {
  "the launch view leaves on its own fade, then goes": (page) =>
    everyLateness(page, { change: ["marksLaunch"], names: ["lervo-leave"], gone: "#launch" }),

  "a pinned row arrives on its own fade": (page) =>
    everyLateness(page, { change: ["marksPin", "wsp_third"], names: ["lervo-arrive"] }),

  "the rows an unfold shows fade in to the end": (page) =>
    everyLateness(page, { change: ["marksUnfold", "wsp_parent"], names: ["lervo-appear"] }),
};
