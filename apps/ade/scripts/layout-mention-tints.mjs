// The layout check's mention tints (ADE design system, "States"): a held mention keeps the tint it has
// under the pointer, and its words stay at 4.5:1 or more over it, in light and dark, for a backed
// and an unsent name. Until pli_f72d03f2 a held name took a tint of its own, which the color
// transition faded in, so a press read as a flicker (Mira).
/* global document, getComputedStyle -- handed to the page */
import assert from "node:assert/strict";

/** Longer than a mention's color change. */
const SETTLED_MS = 400;

/** The least contrast a mention's words keep (WCAG AA for text). */
const LEAST_CONTRAST = 4.5;

/**
 * The mention's tint and words, and the backdrop under it, as the page computes them, each as
 * `[red, green, blue, alpha]` with channels from 0 to 1.
 */
const colorsOf = (page, selector) =>
  page.evaluate((at) => {
    const parse = (color) => {
      const srgb = /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.e-]+))?\)$/u.exec(
        color,
      );
      if (srgb !== null) return [srgb[1], srgb[2], srgb[3], srgb[4] ?? 1].map(Number);
      const rgb = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/u.exec(color);
      if (rgb === null) throw new Error(`cannot read the color ${color}`);
      return [rgb[1] / 255, rgb[2] / 255, rgb[3] / 255, Number(rgb[4] ?? 1)];
    };
    const mention = document.querySelector(at);
    const style = getComputedStyle(mention);
    return {
      tint: parse(style.backgroundColor),
      words: parse(style.color),
      backdrop: parse(getComputedStyle(mention.parentElement).backgroundColor),
    };
  }, selector);

/** `top` laid over the opaque `bottom`. */
const over = (top, bottom) =>
  bottom.map((channel, index) => top[index] * top[3] + channel * (1 - top[3]));

const luminance = (color) => {
  const [red, green, blue] = color.map((channel) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};

/** The contrast of the words over the tint on the backdrop. */
function contrastOf({ tint, words, backdrop }) {
  const ground = luminance(over(tint, backdrop));
  const ink = luminance(over(words, over(tint, backdrop)));
  return (Math.max(ground, ink) + 0.05) / (Math.min(ground, ink) + 0.05);
}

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
        assert.notDeepEqual(hover.tint, rest.tint, "a mention under the pointer looks as at rest");
        assert.deepEqual(held.tint, hover.tint, "a held mention leaves its hover tint");
        const contrast = contrastOf(held);
        assert.ok(
          contrast >= LEAST_CONTRAST,
          `a held mention's words are at ${contrast.toFixed(2)}:1, under ${LEAST_CONTRAST}:1`,
        );
      },
    ]),
  ),
);
