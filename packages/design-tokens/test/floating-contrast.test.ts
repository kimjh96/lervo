import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The token renderer is a plain build script without type declarations.
import { resolve } from "../scripts/design-tokens.mjs";
// @ts-expect-error The token file reader is a plain build script without type declarations.
import { PACKAGE_ROOT, TOKEN_FILE } from "../scripts/token-file.mjs";

type Mode = "light" | "dark";

/** WCAG 2.2's least contrast for text, and for a graphic that carries meaning. */
const TEXT = 4.5;
const GRAPHIC = 3;

/** What floating glass holds: words in the text and failure colors, and marks in the others. */
const HELD: [path: string[], least: number][] = [
  [["text", "primary"], TEXT],
  [["text", "secondary"], TEXT],
  [["text", "tertiary"], TEXT],
  [["text", "link"], TEXT],
  [["status", "failed"], TEXT],
  [["status", "working"], GRAPHIC],
  [["status", "needsYou"], GRAPHIC],
  [["status", "info"], GRAPHIC],
  [["accent"], GRAPHIC],
];

/** A color's red, green, blue, and alpha, each from 0 to 1. */
type Rgba = readonly [red: number, green: number, blue: number, alpha: number];

function parse(value: string): Rgba {
  const hex = /^#([\dA-F]{2})([\dA-F]{2})([\dA-F]{2})$/iu.exec(value)?.slice(1);
  if (hex !== undefined) {
    const [red = 0, green = 0, blue = 0] = hex.map((part) => Number.parseInt(part, 16) / 255);
    return [red, green, blue, 1];
  }
  const parts = /^rgba\(([\d.]+),([\d.]+),([\d.]+),([\d.]+)\)$/u.exec(value)?.slice(1).map(Number);
  if (parts === undefined) throw new Error(`Not a color this test reads: ${value}`);
  const [red = 0, green = 0, blue = 0, alpha = 0] = parts;
  return [red / 255, green / 255, blue / 255, alpha];
}

/** `share` of one color mixed into another, as CSS `color-mix(in srgb)` mixes them. */
function mix(one: Rgba, share: number, other: Rgba): Rgba {
  const alpha = one[3] * share + other[3] * (1 - share);
  const channel = (at: 0 | 1 | 2) =>
    (one[at] * one[3] * share + other[at] * other[3] * (1 - share)) / alpha;
  return [channel(0), channel(1), channel(2), alpha];
}

/** What shows of a fill over an opaque ground. */
const over = (fill: Rgba, ground: Rgba): Rgba => {
  const channel = (at: 0 | 1 | 2) => fill[at] * fill[3] + ground[at] * (1 - fill[3]);
  return [channel(0), channel(1), channel(2), 1];
};

const luminance = ([red, green, blue]: Rgba) => {
  const linear = (value: number) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
};

const contrast = (one: Rgba, other: Rgba) => {
  const [low = 0, high = 0] = [luminance(one), luminance(other)].sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
};

interface Tokens {
  color: Record<string, unknown>;
  opacity: { tint: Record<"hover" | "pressed" | "dropping", { $value: number }> };
}
const tokens = JSON.parse(await readFile(join(PACKAGE_ROOT, TOKEN_FILE), "utf8")) as Tokens;

/** A semantic color in a mode. */
function color(path: string[], mode: Mode): Rgba {
  let token: unknown = tokens.color;
  for (const name of path) token = (token as Record<string, unknown>)[name];
  const { $extensions } = token as { $extensions: Record<string, Record<Mode, string>> };
  return parse(resolve(tokens, $extensions["dev.lervo.modes"]?.[mode]) as string);
}

describe("the cap of floating glass", () => {
  // The cap is the brightest tone behind words in dark mode and the darkest in light mode, whatever
  // image lies under the glass. Before it, a white image left the faint words at 1.38:1 on a card.
  it.each(["light", "dark"] as const)("keeps what the glass holds readable, %s", (mode) => {
    const cap = color(["surface", "floatingCap"], mode);
    const short = HELD.map(([path, least]) => ({
      name: path.join("."),
      ratio: contrast(color(path, mode), cap),
      least,
    })).filter(({ ratio, least }) => ratio < least);
    expect(short).toEqual([]);
  });

  // A menu's rows lay a fill over the cap: its faint words take the secondary color on the row the
  // pointer chose, and the primary color while it is held down (`PopoverMenu`).
  it.each(["light", "dark"] as const)("keeps the words of a chosen row readable, %s", (mode) => {
    const cap = color(["surface", "floatingCap"], mode);
    const primary = color(["text", "primary"], mode);
    const chosen = color(["surface", "selected"], mode);
    const pressed = mix(primary, tokens.opacity.tint.pressed.$value, chosen);
    expect(
      contrast(color(["text", "secondary"], mode), over(chosen, cap)),
      "chosen",
    ).toBeGreaterThanOrEqual(TEXT);
    expect(contrast(primary, over(pressed, cap)), "held down").toBeGreaterThanOrEqual(TEXT);
  });

  // The floating button's cap takes a step of the primary color under the pointer and one more while
  // it is held down, so its words take the primary color then (`FloatingButton`).
  it.each(["light", "dark"] as const)("keeps the floating button's words readable, %s", (mode) => {
    const primary = color(["text", "primary"], mode);
    const { hover, pressed } = tokens.opacity.tint;
    const pointed = mix(primary, hover.$value, color(["surface", "floatingCap"], mode));
    const held = mix(primary, pressed.$value, pointed);
    expect(
      contrast(color(["text", "secondary"], mode), pointed),
      "under the pointer",
    ).toBeGreaterThanOrEqual(TEXT);
    expect(contrast(color(["text", "primary"], mode), held), "held down").toBeGreaterThanOrEqual(
      TEXT,
    );
  });

  // While files are dragged over the window, the reply card's cap takes the accent under its hint in
  // the primary color and its placeholder in the secondary one (`InputCard`).
  it.each(["light", "dark"] as const)(
    "keeps the words of a card files reach readable, %s",
    (mode) => {
      const cap = color(["surface", "floatingCap"], mode);
      const tinted = mix(color(["accent"], mode), tokens.opacity.tint.dropping.$value, cap);
      for (const words of ["primary", "secondary"])
        expect(contrast(color(["text", words], mode), tinted), words).toBeGreaterThanOrEqual(TEXT);
    },
  );
});
