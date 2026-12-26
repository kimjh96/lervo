// The contrast of an element's words over what they stand on, for the interface's WebKit checks
// (ADE design system, "States"; WCAG 2.2 AA).
/* global document, getComputedStyle -- handed to the page */

/** The least contrast an element's words keep (WCAG AA for text). */
export const LEAST_CONTRAST = 4.5;

/**
 * An element's words, and the fills under them from its own outwards to the first opaque one, as
 * the page computes them, each as `[red, green, blue, alpha]` with channels from 0 to 1.
 */
export const colorsOf = (page, selector) =>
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
    const element = document.querySelector(at);
    const fills = [];
    for (let box = element; box !== null; box = box.parentElement) {
      fills.push(parse(getComputedStyle(box).backgroundColor));
      if (fills.at(-1)[3] === 1) return { words: parse(getComputedStyle(element).color), fills };
    }
    throw new Error(`${at} stands on no opaque fill`);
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

/** The contrast of the words over the fills under them. */
export function contrastOf({ words, fills }) {
  const under = fills
    .slice(0, -1)
    .reduceRight((ground, fill) => over(fill, ground), [...fills.at(-1).slice(0, 3)]);
  const ground = luminance(under);
  const ink = luminance(over(words, under));
  return (Math.max(ground, ink) + 0.05) / (Math.min(ground, ink) + 0.05);
}
