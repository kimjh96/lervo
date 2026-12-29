// The layout check's marks that end on their own fades (ADE motion, "Coming and going" and "Moving
// a row"; pli_6e034340). The launch view leaves on a fade its element holds on, and a pinned row and
// the rows an unfold shows fade in on their spaces' clocks (`useItemSpace`). A mark taken off on an
// `enter` timer started at the change ran out while a late first frame still held the fade back, so
// the fade was cut: the launch view went from the screen mid-fade, and a pinned row showed whole
// before its fade ended. A pinned row also has to move at all: keyed by its id alone, the row left
// behind took the new key too, so no fade started and the pin scene fails with "no fade started".
// Each check makes the first frame late by blocking the page right after the change, alone and
// under a steady load, and fails when any of those fades ends cancelled instead of played out. A
// row that arrived also stays still once its fade has ended: a row that faded on a CSS animation
// faded again whenever the list reordered by activity, since moving an element restarts its CSS
// animations, and the reorder scene fails with "the reorder replayed". A working row's marks sit in
// the middle of their ring: each face fills its place's height, so the ring keeps an even gap above
// and below it. Each place held its face in a line box of the row's text, which set the face lower
// in a taller place, with a wider gap above it than below (owner, pli_27f0f3ef). The launch view is
// only as large as its mark, in the middle of the window at any size: as large as the window, it
// made WebKit hold pictures of that size at every launch (pli_91cc0ccc).
/* global document, getComputedStyle -- handed to the page */
import assert from "node:assert/strict";

import { arrivalFades, keepArrivalFades } from "./arrival-fades.mjs";

/** The launch view the page draws, as the page names it. */
const launchViewOf = (page) => page.evaluate(() => globalThis.__layout.launchView);

/** How late the first frame comes, as a part of `enter`. */
const LATE = [0, 0.6];

/**
 * Makes `change` in the page, then blocks the page for `late` of `enter` before the first frame,
 * optionally under a load that takes most of every frame, and reads how each fade ended: "finished"
 * once played out, "cancelled" once cut. The fades are the CSS animations named in `names`, or
 * without `names` the arrival fades the change started (`keepArrivalFades`). With `gone`, it also
 * waits until the element it names has left the document.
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
      globalThis.__arrivalFades = [];
      globalThis.__layout[call](...arguments_);
      const fades =
        names === null
          ? globalThis.__arrivalFades.map(({ animation }) => animation)
          : document.getAnimations().filter((animation) => names.includes(animation.animationName));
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
    { change, names: names ?? null, late, load, gone: gone ?? null },
  );

/** Plays `scene` at every lateness, with and without load, on a fresh list each time. */
const everyLateness = async (page, scene) => {
  await keepArrivalFades(page);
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

/** How long the list takes to settle after a change: every fade it starts has ended. */
const SETTLED_MS = 600;

/** The titles of the list's rows, top to bottom. */
const rowTitles = (page) =>
  page.evaluate(() => [...document.querySelectorAll("li")].map((row) => row.textContent.trim()));

/**
 * Each working ring's height, and how far each face in it sits from the ring's top and bottom. A
 * face is the element its place hides from screen readers: an agent's mark, or the count.
 */
const ringGaps = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("[data-tone]")].map((ring) => {
      const box = ring.getBoundingClientRect();
      return {
        height: box.height,
        faces: [...ring.querySelectorAll(":scope > span > span")].map((place) => {
          const face = place.querySelector('[aria-hidden="true"]').getBoundingClientRect();
          return { above: face.top - box.top, below: box.bottom - face.bottom };
        }),
      };
    }),
  );

/** How far a face may sit from its ring's edge: under half a pixel, which no screen shows. */
const EVEN_PX = 0.5;

/** The checks; each opens the layout page itself. */
export const marksChecks = {
  "a working row's marks sit in the middle of their ring": async (page) => {
    await page.evaluate(() => globalThis.__layout.marksWorking());
    await page.waitForTimeout(SETTLED_MS);
    const size = await page.evaluate(() =>
      Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--size-mark-sm"),
      ),
    );
    const rings = await ringGaps(page);
    assert.equal(rings.length, 2, `${rings.length} working rings, not 2`);
    for (const [index, ring] of rings.entries()) {
      assert.ok(
        Math.abs(ring.height - size) < EVEN_PX,
        `ring ${index} is ${ring.height} px tall, not the mark's ${size} px`,
      );
      for (const face of ring.faces)
        assert.ok(
          Math.abs(face.above) < EVEN_PX && Math.abs(face.below) < EVEN_PX,
          `a face in ring ${index} sits ${face.above} px below the ring's top ` +
            `and ${face.below} px above its bottom`,
        );
    }
  },

  "the launch view is as large as its mark, in the middle of the window": async (page) => {
    await page.evaluate(() => globalThis.__layout.marks());
    const { width, height } = page.viewportSize();
    for (const size of [
      { width, height },
      { width, height: height / 2 },
    ]) {
      await page.setViewportSize(size);
      const { view, mark } = await page.evaluate(
        (launch) => {
          const box = (selector) => {
            const { x, y, width, height } = document
              .querySelector(selector)
              .getBoundingClientRect();
            return { x, y, width, height };
          };
          return { view: box(launch), mark: box(`${launch} .launch-mark`) };
        },
        await launchViewOf(page),
      );
      assert.deepEqual(view, mark, "the launch view is not as large as its mark");
      const off = [2 * mark.x + mark.width - size.width, 2 * mark.y + mark.height - size.height];
      assert.ok(
        off.every((by) => Math.abs(by) < 2 * EVEN_PX),
        `the mark is off the middle of ${JSON.stringify(size)} by ${off.join(" and ")} px`,
      );
    }
    await page.setViewportSize({ width, height });
  },

  "the launch view leaves on its own fade, then goes": async (page) =>
    everyLateness(page, {
      change: ["marksLaunch"],
      names: ["lervo-leave"],
      gone: await launchViewOf(page),
    }),

  "a pinned row arrives on its own fade": (page) =>
    everyLateness(page, { change: ["marksPin", "wsp_third"] }),

  "the rows an unfold shows fade in to the end": (page) =>
    everyLateness(page, { change: ["marksUnfold", "wsp_parent"] }),

  "a row that arrived or unfolded stays still when the list reorders after its fade": async (
    page,
  ) => {
    await page.evaluate(() => globalThis.__layout.marks());
    await page.waitForTimeout(SETTLED_MS);
    await keepArrivalFades(page);
    await page.evaluate(() => {
      globalThis.__layout.marksUnfold("wsp_parent");
      globalThis.__layout.marksArrive("wsp_new");
    });
    await page.waitForTimeout(SETTLED_MS);
    const entered = (await arrivalFades(page)).length;
    assert.ok(entered >= 3, `the unfold and the arrival started ${entered} fades, not 3`);
    const before = await rowTitles(page);
    await keepArrivalFades(page);
    await page.evaluate(() => globalThis.__layout.marksActive("wsp_third"));
    await page.waitForTimeout(SETTLED_MS);
    const after = await rowTitles(page);
    assert.notDeepEqual(after, before, "the list did not reorder");
    assert.match(after[0] ?? "", /third/, `the active row is not on top: ${after.join(" | ")}`);
    const replayed = (await arrivalFades(page)).length;
    assert.equal(replayed, 0, `the reorder replayed ${replayed} arrival fades`);
  },
};
