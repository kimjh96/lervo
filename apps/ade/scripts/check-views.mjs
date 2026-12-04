// The view check (ADE motion, "Changing views"). It builds the page of `harness/views`, opens it in
// a headless WebKit, changes views, and reads each glass surface and the old view's words at set
// times of the crossing. WebKit draws no backdrop blur on glass inside a fading layer, so no glass
// surface may sit under a layer whose opacity is below 1; glass both views show in one place
// stands as one surface; glass only the new view shows waits unseen until its view arrives; and the
// old view fades out instead of vanishing. On 2026-12-04 the whole view faded, the reply card with
// it (Mira H17). Headless WebKit draws no blur itself, so the check reads computed values.
//
// It seeks the page's animations to each time instead of waiting for frames, so a slow runner reads
// the same values as a fast one; it reads the copy as it first stands before seeking, so a leaving
// that already ended cannot pass.
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-views.mjs
/* global document, getComputedStyle -- handed to the page */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildPage, serve, webkit } from "./harness-page.mjs";

/** The times of a crossing to read, in milliseconds from the change. */
const TIMES = [0, 25, 50, 75, 100, 125, 150, 175, 200, 250, 300, 350];

/**
 * Changes the view and reads the crossing: as it first stands, then at each time. For every glass
 * surface it reads the opacity of the layers it sits in, its blur radius, its tint's alpha, its
 * transform, and whether both views share it; and how visible the old view's words still are.
 */
const cross = (page, view) =>
  page.evaluate(
    ([name, times]) => {
      const chain = (element) => {
        let opacity = 1;
        for (let box = element; box !== null; box = box.parentElement)
          opacity *= Number(getComputedStyle(box).opacity);
        return opacity;
      };
      const read = (at) => {
        const glass = [...document.querySelectorAll("[data-glass]")].map((element) => {
          const style = getComputedStyle(element);
          const tint = /rgba?\(([^)]*)\)/u.exec(style.backgroundColor)?.[1].split(",") ?? [];
          return {
            layer: element.closest("[data-leaving]") === null ? "arriving" : "leaving",
            opacity: chain(element),
            blur: Number(/blur\(([\d.]+)px\)/u.exec(style.backdropFilter)?.[1] ?? 0),
            alpha: tint.length === 4 ? Number(tint[3]) : tint.length === 3 ? 1 : 0,
            transform: style.transform,
            shared: element.hasAttribute("data-shared"),
          };
        });
        const words = [...document.querySelectorAll("[data-leaving] p")].map(chain);
        return { at, glass, words: words.length === 0 ? null : Math.max(...words) };
      };
      globalThis.__views.show(name);
      const first = read("first");
      const animations = document.getAnimations();
      return {
        first,
        samples: times.map((time) => {
          for (const animation of animations) animation.currentTime = time;
          return read(time);
        }),
      };
    },
    [view, TIMES],
  );

const settle = (page) => page.waitForTimeout(600);

/** Shows `from`, lets it settle, then changes to `to`. */
async function change(page, from, to) {
  await page.evaluate((view) => globalThis.__views.show(view), from);
  await settle(page);
  return cross(page, to);
}

/** Every glass surface at every time sits in layers that do not fade, and the scene has glass. */
function assertNoFadingGlass({ samples }, scene) {
  assert.ok(
    samples.some((sample) => sample.glass.length > 0),
    `${scene}: the scene has no glass, so nothing was checked`,
  );
  for (const sample of samples)
    for (const glass of sample.glass)
      assert.equal(
        glass.opacity,
        1,
        `${scene} at ${sample.at} ms: ${glass.layer} glass sits in a layer at opacity ${glass.opacity.toFixed(2)}`,
      );
}

const checks = {
  "the old view fades out over leave instead of vanishing": async (page) => {
    const { first, samples } = await change(page, "first", "start");
    assert.ok(first.words !== null && first.words > 0.9, `the old words start at ${first.words}`);
    const middle = samples.find((sample) => sample.at === 100)?.words;
    assert.ok(middle > 0.1 && middle < 0.9, `halfway through leave the old words are at ${middle}`);
    const end = samples.at(-1).words;
    assert.ok(end === null || end < 0.05, `after leave the old words are still at ${end}`);
  },

  "glass never sits in a fading layer as a view arrives or leaves": async (page) => {
    for (const [from, to] of [
      ["start", "first"],
      ["first", "start"],
      ["first", "narrow"],
    ])
      assertNoFadingGlass(await change(page, from, to), `${from} to ${to}`);
  },

  "glass only the new view shows waits unseen, then opens with its view": async (page) => {
    const { samples } = await change(page, "start", "first");
    for (const sample of samples.filter((each) => each.at < 100))
      for (const glass of sample.glass.filter((each) => each.layer === "arriving"))
        assert.ok(
          glass.blur < 0.5 && glass.alpha < 0.01,
          `at ${sample.at} ms the new view's glass already shows blur ${glass.blur} and tint ${glass.alpha}`,
        );
    const opened = samples.at(-1).glass.filter((each) => each.layer === "arriving");
    assert.ok(opened.length > 0, "the new view shows no glass");
    for (const glass of opened)
      assert.ok(glass.blur > 20 && glass.alpha > 0.3, `the opened glass shows blur ${glass.blur}`);
  },

  "the reply card both conversations show stays whole while its content changes": async (page) => {
    const crossing = await change(page, "first", "second");
    assertNoFadingGlass(crossing, "first to second");
    for (const sample of [crossing.first, ...crossing.samples]) {
      const card = sample.glass.find((glass) => glass.layer === "arriving");
      assert.ok(card !== undefined, `at ${sample.at}: the second conversation shows no reply card`);
      assert.ok(card.shared, `at ${sample.at}: the second conversation's card is not shared`);
      assert.ok(
        card.blur > 20 && card.transform === "none",
        `at ${sample.at}: the card shows blur ${card.blur} and ${card.transform}`,
      );
      for (const copy of sample.glass.filter((glass) => glass.layer === "leaving" && glass.shared))
        assert.equal(copy.blur, 0, `at ${sample.at}: the old card draws a second glass`);
    }
  },
};

const directory = mkdtempSync(join(tmpdir(), "lervo-views-"));
let failed = 0;
try {
  await buildPage("views", directory);
  const site = await serve(directory);
  const browser = await (await webkit()).launch();
  try {
    for (const [name, check] of Object.entries(checks)) {
      const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      try {
        await page.goto(site.url);
        await page.waitForFunction(() => globalThis.__views !== undefined);
        await check(page);
        assert.deepEqual(errors, []);
        process.stdout.write(`ok      ${name}\n`);
      } catch (error) {
        failed += 1;
        process.stdout.write(`FAILED  ${name}\n        ${error.message}\n`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
    site.close();
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
process.exitCode = failed === 0 ? 0 : 1;
