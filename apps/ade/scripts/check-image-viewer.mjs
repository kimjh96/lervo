// The image viewer check (Lervo ADE sessions, "Images in a message"; ADE motion, rule 3). It builds
// the page of `harness/image-viewer`, opens it in a headless WebKit, moves between images, and reads
// every image's opacity at set times of the crossing. The image moved away from fades out as the
// new one fades in, on one clock over `enter`, so the opacities of every image on the stage add up
// to 1 in every frame. On 0fd7cb13a an image that still left from an earlier move kept its own
// clock: moved twice 100 ms apart, the stage showed 0.84 of an image 24 ms after the second move,
// and moved back to an image that still left, 1.50 (Bora, pli_1099e63c).
//
// It also opens an image through the conversation's provider, whose viewer loads as its own chunk
// so the start screen stays within its budget (ADE performance, "Size"), and sees the viewer open.
//
// It seeks the page's animations to each time instead of waiting for frames, so a slow runner reads
// the same values as a fast one.
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-image-viewer.mjs
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildPage, openServed, serve, webkit } from "./harness-page.mjs";

/** The times of a crossing to read, in milliseconds from the last move. */
const TIMES = [0, 24, 48, 72, 96, 120, 144, 168, 192, 240];

/**
 * Opens the viewer at its first image, ends the opening, then moves to each index in turn, the
 * moves `apart` milliseconds apart on the page's clocks. Returns how many images the stage holds
 * and the sum of their opacities at each time after the last move.
 */
const moves = (page, indexes, apart) =>
  page.evaluate(
    ([steps, gap, times]) => {
      const chain = (element) => {
        let opacity = 1;
        for (let box = element; box !== null; box = box.parentElement)
          opacity *= Number(getComputedStyle(box).opacity);
        return opacity;
      };
      const finite = () =>
        document
          .getAnimations()
          .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
      // Each motion that still runs stands where its own clock is; one that ended stays ended.
      const running = () => finite().filter((animation) => animation.playState !== "finished");
      globalThis.__viewer.show(0);
      for (const animation of finite()) animation.finish();
      for (const [step, index] of steps.entries()) {
        if (step > 0)
          for (const animation of running()) {
            animation.pause();
            animation.currentTime = (animation.currentTime ?? 0) + gap;
          }
        globalThis.__viewer.show(index);
      }
      const clocks = running().map((animation) => {
        animation.pause();
        return [animation, animation.currentTime ?? 0];
      });
      return times.map((time) => {
        for (const [animation, start] of clocks) animation.currentTime = start + time;
        const images = [...document.querySelectorAll("[role=dialog] img")].map(chain);
        return {
          at: time,
          images: images.length,
          sum: images.reduce((total, opacity) => total + opacity, 0),
          each: images,
        };
      });
    },
    [indexes, apart, TIMES],
  );

/** Asserts the stage shows one whole image in every frame read. */
function showsOneImage(samples, holds) {
  assert.equal(samples[0].images, holds, `the stage holds ${samples[0].images} images`);
  for (const { at, sum, each } of samples)
    assert.ok(
      sum > 0.95 && sum < 1.05,
      `at ${at} ms the stage shows ${sum.toFixed(2)} of an image: ${each.map((opacity) => opacity.toFixed(2)).join(", ")}`,
    );
}

const checks = {
  "an image opened through the conversation shows its viewer in the next frame": async (page) => {
    await page.evaluate(() => globalThis.__viewer.conversation());
    // The viewer's chunk has loaded once its module has run. Importing the same chunk again
    // resolves after the provider's own import, which the page started first, has settled.
    await page.waitForFunction(() =>
      performance.getEntriesByType("resource").some((entry) => /image-viewer/u.test(entry.name)),
    );
    // A loaded chunk renders at once. React.lazy suspended even then, and the viewer opened
    // about 830 ms after the press (Orin, pli_3438bc9f), which a wait for the dialog never saw.
    const shown = await page.evaluate(async () => {
      const chunk = performance
        .getEntriesByType("resource")
        .find((entry) => /image-viewer/u.test(entry.name)).name;
      await import(chunk);
      document.querySelector("[data-open]").click();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return [...document.querySelectorAll("[role=dialog] img")].map((image) => image.alt);
    });
    assert.deepEqual(shown, ["Second image"]);
  },

  "an image moved to crosses the one it replaces on one clock": async (page) => {
    showsOneImage(await moves(page, [1], 0), 2);
  },

  "images moved through 40 ms apart cross on the last move's clock": async (page) => {
    showsOneImage(await moves(page, [1, 2], 40), 3);
  },

  "images moved through 100 ms apart cross on the last move's clock": async (page) => {
    showsOneImage(await moves(page, [1, 2], 100), 3);
  },

  "images moved through 160 ms apart cross on the last move's clock": async (page) => {
    showsOneImage(await moves(page, [1, 2], 160), 3);
  },

  "an image moved back to while it leaves crosses on one clock": async (page) => {
    // The first image is still on the stage, leaving, when the viewer moves back to it.
    const samples = await moves(page, [1, 0], 100);
    for (const { at, sum, each } of samples)
      assert.ok(
        sum > 0.95 && sum < 1.05,
        `at ${at} ms the stage shows ${sum.toFixed(2)} of an image: ${each.map((opacity) => opacity.toFixed(2)).join(", ")}`,
      );
  },
};

const directory = mkdtempSync(join(tmpdir(), "lervo-image-viewer-"));
let failed = 0;
try {
  await buildPage("image-viewer", directory);
  const site = await serve(directory);
  const browser = await (await webkit()).launch();
  try {
    for (const [name, check] of Object.entries(checks)) {
      const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      try {
        await openServed(page, site);
        await page.waitForFunction(() => globalThis.__viewer !== undefined);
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
if (failed > 0) process.exit(1);
