import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The literal check is a plain build script without type declarations.
import {
  checkLiterals,
  componentViolations,
  stylesheetViolations,
} from "../scripts/check-literals.mjs";

describe("the design value check", () => {
  it("finds no literal design value in the interface", async () => {
    expect(await checkLiterals(join(import.meta.dirname, "../../.."))).toEqual([]);
  });

  it("rejects literal colors, sizes, type values, and opacities, and allows the exceptions", () => {
    const css = `
      .a { color: #fff; width: 34px; font-weight: 500; opacity: 0.45; max-width: 80%; }
      .b { border: 1px solid var(--color-border-subtle); margin: 0; width: 100%; line-height: 1; }
      .c { mask-image: linear-gradient(to top, transparent 0, #000 var(--space-24)); }
      @media (width < 760px) { .d { gap: var(--space-8); } }
      @media (width < 500px) { .e { gap: var(--space-8); } }
      @keyframes in { from { opacity: 0; } }
      .f { opacity: 0; } .f:hover { opacity: 1; }
    `;
    expect(stylesheetViolations(css, "x.css", new Set(["760px"]))).toEqual([
      "x.css: @media uses 500px, which is not a layout breakpoint",
      "x.css: color uses a literal color",
      "x.css: width uses 34px, which is not a token",
      "x.css: font-weight uses 500, which is not a token",
      "x.css: opacity uses 0.45, which is not a token",
      "x.css: max-width uses 80%, which is not a token",
    ]);
  });

  it("allows one scroll edge length, the token, and rejects a second", () => {
    const one = `.a { --scroll-edge: var(--size-scroll-edge); } .a[x] { --scroll-edge-top: var(--scroll-edge); }`;
    expect(stylesheetViolations(one, "x.css", new Set())).toEqual([]);
    const two = `.m { --scroll-edge: var(--space-28); } .m[x] { --scroll-edge-bottom: var(--space-24); }`;
    expect(stylesheetViolations(two, "x.css", new Set())).toEqual([
      "x.css: --scroll-edge is var(--space-28); every scroll edge fades over size.scrollEdge",
      "x.css: --scroll-edge-bottom is var(--space-24); every scroll edge fades over size.scrollEdge",
    ]);
  });

  it("rejects sizes passed to components as numbers", () => {
    expect(componentViolations(`<ArrowUpIcon size={16} />`, "x.tsx")).toEqual([
      "x.tsx: a size is passed as a number instead of a token",
    ]);
    expect(componentViolations(`<ArrowUpIcon size="lg" />`, "x.tsx")).toEqual([]);
  });

  it("rejects a unitless line height used as a length", () => {
    const css = `
      .a { min-height: var(--type-meta-line-height); }
      .b { min-height: calc(var(--type-meta-size) * var(--type-meta-line-height)); }
    `;
    expect(stylesheetViolations(css, "x.css", new Set())).toEqual([
      "x.css: min-height uses a unitless line height as a length",
    ]);
  });

  it("rejects literal mix strengths, viewport lengths, scales, filters, and percent radii", () => {
    const css = `
      .a { background: color-mix(in srgb, var(--color-accent) 14%, transparent); }
      .b { background: color-mix(in srgb, var(--color-accent) calc(var(--opacity-tint-mention) * 100%), transparent); }
      .b:hover { background: color-mix(in srgb, var(--color-accent) calc((var(--opacity-tint-mention-active) - var(--opacity-tint-hover)) * 100%), transparent); }
      .b[x] { background: color-mix(in srgb, var(--color-accent) calc((var(--opacity-tint-mention) - 0.1) * 100%), transparent); }
      .b[y] { background: color-mix(in srgb, var(--color-accent) calc((var(--opacity-tint-mention) - var(--opacity-tint-hover) / 2) * 100%), transparent); }
      .b[z] { background: color-mix(in srgb, var(--color-accent) calc(var(--opacity-tint-mention, 0.1) * 100%), transparent); }
      .b[w] { background: color-mix(in srgb, var(--color-accent) calc(var(--opacity-tint-mention) / 2 * 100%), transparent); }
      .c { max-height: 50vh; height: 100vh; }
      @keyframes rise { from { transform: scale(0.98); } to { transform: scale(1); } }
      .d { filter: brightness(1.08); backdrop-filter: blur(0) saturate(1); }
      .e { border-radius: 50%; }
      .f { transform: scale(var(--motion-scale)); }
    `;
    expect(stylesheetViolations(css, "x.css", new Set())).toEqual([
      "x.css: background mixes a color at a strength that is not a token",
      "x.css: background mixes a color at a strength that is not a token",
      "x.css: background mixes a color at a strength that is not a token",
      "x.css: background mixes a color at a strength that is not a token",
      "x.css: background mixes a color at a strength that is not a token",
      "x.css: max-height uses 50vh, which is not a token",
      "x.css: transform uses scale(0.98), which is not a token",
      "x.css: filter uses brightness(1.08), which is not a token",
      "x.css: border-radius uses 50%, which is not a token",
    ]);
  });
});
