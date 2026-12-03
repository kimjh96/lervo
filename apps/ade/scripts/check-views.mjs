// The view check (ADE motion, "Changing views"). It builds the page of `harness/views`, opens it in
// a headless WebKit, changes views, and samples every frame of the crossing. WebKit draws no
// backdrop blur on glass inside a fading layer, so no glass surface may sit under a layer whose
// opacity is below 1; and a glass surface both views show in one place stands as one surface, with
// its blur and its size whole in every frame. On 2026-12-04 the whole view faded, the reply card
// with it (Mira H17). Headless WebKit draws no blur itself, so the check reads computed values.
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-views.mjs
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildPage, serve, webkit } from "./harness-page.mjs";

const FRAMES = 30;

/**
 * Changes the view and samples each frame: for every glass surface, the opacity of the layers it
 * sits in, its blur, its transform, and whether both views share it; and how visible the old
 * view's words still are.
 */
const cross = (page, view) =>
  page.evaluate(
    ([name, frames]) =>
      new Promise((done) => {
        const samples = [];
        const sample = () => {
          const glass = [...document.querySelectorAll("[data-glass]")].map((element) => {
            let opacity = 1;
            for (let box = element; box !== null; box = box.parentElement)
              opacity *= Number(getComputedStyle(box).opacity);
            const style = getComputedStyle(element);
            const layer = element.closest("[data-leaving]") === null ? "arriving" : "leaving";
            return {
              layer,
              opacity,
              blur: style.backdropFilter,
              transform: style.transform,
              shared: element.hasAttribute("data-shared"),
            };
          });
          const words = [...document.querySelectorAll("[data-leaving] p")].map((element) => {
            let opacity = 1;
            for (let box = element; box !== null; box = box.parentElement)
              opacity *= Number(getComputedStyle(box).opacity);
            return opacity;
          });
          samples.push({ glass, words: words.length === 0 ? null : Math.max(...words) });
          if (samples.length < frames) requestAnimationFrame(sample);
          else done(samples);
        };
        globalThis.__views.show(name);
        sample();
      }),
    [view, FRAMES],
  );

const settle = (page) => page.waitForTimeout(600);

/** Every glass surface in every frame sits in layers that do not fade. */
function assertNoFadingGlass(samples) {
  samples.forEach((frame, index) => {
    for (const glass of frame.glass)
      assert.equal(
        glass.opacity,
        1,
        `frame ${index}: ${glass.layer} glass sits in a layer at opacity ${glass.opacity.toFixed(2)}`,
      );
  });
}

const checks = {
  "the old view fades out over leave instead of vanishing": async (page) => {
    await page.evaluate(() => globalThis.__views.show("first"));
    await settle(page);
    const words = (await cross(page, "start")).map((frame) => frame.words);
    assert.ok(words[0] !== null && words[0] > 0.9, `the old words start at ${words[0]}`);
    const fading = words.filter((opacity) => opacity !== null && opacity > 0.05 && opacity < 0.95);
    assert.ok(fading.length >= 3, `the old words fade in ${fading.length} frames`);
  },

  "glass never sits in a fading layer as a view arrives or leaves": async (page) => {
    for (const [from, to] of [
      ["start", "first"],
      ["first", "start"],
      ["first", "narrow"],
    ]) {
      await page.evaluate((view) => globalThis.__views.show(view), from);
      await settle(page);
      assertNoFadingGlass(await cross(page, to));
    }
  },

  "the reply card both conversations show stays whole while its content changes": async (page) => {
    await page.evaluate(() => globalThis.__views.show("first"));
    await settle(page);
    const samples = await cross(page, "second");
    assertNoFadingGlass(samples);
    const whole = samples[0].glass.find((glass) => glass.layer === "arriving");
    assert.ok(whole !== undefined, "the second conversation shows no reply card");
    samples.forEach((frame, index) => {
      const card = frame.glass.find((glass) => glass.layer === "arriving");
      assert.ok(card !== undefined, `frame ${index}: the reply card is gone`);
      assert.ok(card.shared, `frame ${index}: the second conversation's card is not shared`);
      assert.ok(
        card.blur.startsWith("blur(") && card.transform === "none",
        `frame ${index}: the card shows ${card.blur} and ${card.transform}`,
      );
      for (const copy of frame.glass.filter((glass) => glass.layer === "leaving" && glass.shared))
        assert.equal(copy.blur, "none", `frame ${index}: the old card draws a second glass`);
    });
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
