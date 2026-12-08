// The layout check's fold (ADE design system, "States"): a held fold's target fill lies under its
// caret, so the press never veils the caret it folds. Until #1575's fix the fill was the fold's
// positioned `::after`, which painted over the caret. The check paints whichever pseudo-element
// draws the fill solid red and reads the caret's box: the red must show, and so must the caret.
/* global document, Image -- handed to the page */
import assert from "node:assert/strict";

/** The fill the check paints, so nothing else in the box can match it by chance. */
const PROBE = "rgb(255, 0, 0)";

/** Longer than a press takes to show. */
const SETTLED_MS = 400;

/** The share of the caret's box that must be the probe fill, so the check paints something. */
const LEAST_FILL_SHARE = 0.5;

/** The share of the caret's box that must still not be the probe fill. */
const LEAST_CARET_SHARE = 0.05;

/** The share of a screenshot's pixels near the probe color. */
const probeShare = (page, shot) =>
  page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const { data: pixels } = context.getImageData(0, 0, image.width, image.height);
    let red = 0;
    for (let at = 0; at < pixels.length; at += 4)
      // Near the probe, in case the screenshot's color profile moves it by a step.
      if (pixels[at] > 240 && pixels[at + 1] < 16 && pixels[at + 2] < 16) red += 1;
    return red / (pixels.length / 4);
  }, shot.toString("base64"));

/** The checks; each opens the layout page itself. */
export const foldChecks = Object.fromEntries(
  ["light", "dark"].map((scheme) => [
    `a held fold's fill lies under its caret in ${scheme}`,
    async (page) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.evaluate(() => globalThis.__layout.fold());
      // No change of color, so the shot never lands while the fill is still fading in.
      const held = '[aria-hidden="true"]:active';
      await page.addStyleTag({
        content: `${held}::before, ${held}::after { background: ${PROBE} !important; transition: none !important; }`,
      });
      const caret = await page.evaluate(() => {
        const box = document.querySelector('[aria-hidden="true"] svg').getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      });
      await page.mouse.move(caret.x + caret.width / 2, caret.y + caret.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(SETTLED_MS);
      const share = await probeShare(page, await page.screenshot({ clip: caret }));
      await page.mouse.up();
      assert.ok(
        share >= LEAST_FILL_SHARE,
        `the held fold shows no fill (${(share * 100).toFixed(1)}% of the box)`,
      );
      assert.ok(
        1 - share >= LEAST_CARET_SHARE,
        `the held fold's fill covers its caret (${((1 - share) * 100).toFixed(1)}% shows it)`,
      );
    },
  ]),
);
