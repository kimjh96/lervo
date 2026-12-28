// The checks of an image while it is prepared, in the questions harness (Lervo ADE sessions,
// "Pasting"): its tile shows the image from its own bytes at once, at an address the app window's
// content security policy allows (pli_8ed48fc0).
/* global document */
import assert from "node:assert/strict";

const IMAGE = "/Users/me/Pictures/a.png";
const PREPARING = "form li[data-preparing] img";

/** The checks of an image on its way into the card in one theme, by name. */
export const imagePreviewChecks = (theme, { show, settle, shoot }) => ({
  [`an image shows while it is prepared, in ${theme}`]: async (page) => {
    await show(page, "L2", theme);
    await page.evaluate((path) => {
      globalThis.__questions.holdPreparation();
      globalThis.__questions.drop([path]);
    }, IMAGE);
    await page.waitForFunction((tile) => document.querySelector(tile)?.complete, PREPARING);
    await settle(page);
    const width = await page.evaluate(
      (tile) => document.querySelector(tile).naturalWidth,
      PREPARING,
    );
    await shoot(page, `image-preparing-${theme}`);
    assert.ok(width > 0, `${theme}: the tile shows a broken image`);
  },
});
