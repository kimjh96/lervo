// The layout check's mention tints (ADE design system, "States"): a held mention keeps the tint it has
// under the pointer, and its words stay at 4.5:1 or more over it, in light and dark, for a backed
// and an unsent name. Until pli_f72d03f2 a held name took a tint of its own, which the color
// transition faded in, so a press read as a flicker (Mira).
import assert from "node:assert/strict";

import { colorsOf, contrastOf, LEAST_CONTRAST } from "./contrast.mjs";

/** Longer than a mention's color change. */
const SETTLED_MS = 400;

const TONES = {
  backed: '[role="button"]:not([data-unsent])',
  unsent: '[role="button"][data-unsent]',
};

/** The checks; each opens the layout page itself. */
export const mentionTintChecks = Object.fromEntries(
  ["light", "dark"].flatMap((scheme) =>
    Object.entries(TONES).map(([tone, selector]) => [
      `a held ${tone} mention keeps its hover tint and its words at 4.5:1 in ${scheme}`,
      async (page) => {
        await page.emulateMedia({ colorScheme: scheme });
        await page.evaluate(() => globalThis.__layout.mentionTints());
        await page.mouse.move(0, 0);
        await page.waitForTimeout(SETTLED_MS);
        const rest = await colorsOf(page, selector);
        await page.hover(selector);
        await page.waitForTimeout(SETTLED_MS);
        const hover = await colorsOf(page, selector);
        await page.mouse.down();
        await page.waitForTimeout(SETTLED_MS);
        const held = await colorsOf(page, selector);
        await page.mouse.up();
        assert.notDeepEqual(
          hover.fills[0],
          rest.fills[0],
          "a mention under the pointer looks as at rest",
        );
        assert.deepEqual(held.fills[0], hover.fills[0], "a held mention leaves its hover tint");
        const contrast = contrastOf(held);
        assert.ok(
          contrast >= LEAST_CONTRAST,
          `a held mention's words are at ${contrast.toFixed(2)}:1, under ${LEAST_CONTRAST}:1`,
        );
      },
    ]),
  ),
);
