import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The pressed check is a plain build script without type declarations.
import { checkPressed, elementOf, pressedViolations } from "../scripts/check-pressed.mjs";
// @ts-expect-error The selector reader is a plain build script without type declarations.
import { specificity, splitOutside, topLevel } from "../scripts/selectors.mjs";

const violation = (name: string) =>
  `x.css: ${name} answers the pointer but shows no press from opacity.tint.pressed, and only an image control darkens by filter.imagePressed`;

const images = (...names: string[]) => new Set(names.map((name) => `x.css ${name}`));

describe("the pressed control check", () => {
  it("finds no design-system control that looks the same held down as under the pointer", async () => {
    expect(await checkPressed(join(import.meta.dirname, "../../.."))).toEqual([]);
  });

  it("rejects a control that answers the pointer but shows no press from a pressed token", () => {
    const css = `
      .cursor { cursor: pointer; }
      .zoom { cursor: zoom-in; }
      .hover:hover:not(:disabled, [aria-pressed="true"]) { background: var(--color-surface-hover); }
      .menu[data-active] { background: var(--color-surface-selected); }
      .literal { cursor: pointer; }
      .literal:active { background: var(--color-surface-selected); }
      .elsewhere { cursor: pointer; }
      .other:active { background: color-mix(in srgb, var(--color-text-primary) calc(var(--opacity-tint-pressed) * 100%), transparent); }
      .ancestor:active .elsewhere { filter: brightness(var(--filter-image-pressed)); }
      .bar select:hover { background: var(--color-surface-hover-filled); }
      .other select:active { filter: brightness(var(--filter-image-pressed)); }
    `;
    expect(pressedViolations(css, "x.css")).toEqual(
      [".cursor", ".zoom", ".hover", ".menu", ".literal", ".elsewhere", ".bar select"].map(
        violation,
      ),
    );
  });

  it("accepts a press on the control itself and ignores a hover that only styles what is inside", () => {
    const css = `
      .tile:hover .remove, .chip:focus-within .remove { opacity: 1; }
      .segment:hover:not(:disabled, [aria-pressed="true"]) { background: var(--color-surface-hover-filled); }
      .segment[aria-pressed="true"]:active:not(:disabled), .segment:active:not(:disabled) {
        background: color-mix(in srgb, var(--color-text-primary) calc(var(--opacity-tint-pressed) * 100%), var(--color-surface-selected));
      }
      .image { cursor: zoom-in; }
      .image:active:not(:disabled) { filter: brightness(var(--filter-image-pressed)); }
      .chip img:hover:not(:disabled) { background: var(--color-surface-hover-filled); }
      .chip img:active { filter: brightness(var(--filter-image-pressed)); }
    `;
    expect(pressedViolations(css, "x.css", images(".image", ".chip img"))).toEqual([]);
  });

  it("rejects a state under the pointer that hides the press", () => {
    const pressed =
      "color-mix(in srgb, var(--color-text-primary) calc(var(--opacity-tint-pressed) * 100%), var(--color-surface-hover))";
    const css = `
      .v { cursor: pointer; }
      .v[data-x]:hover { background: var(--color-surface-hover); }
      .v:active { background: ${pressed}; }
      .b:hover:not(:disabled) { background: var(--color-surface-hover); }
      .b[data-variant="danger"]:hover:not(:disabled) { background: var(--color-surface-selected); }
      .b:active:not(:disabled) { background: ${pressed}; }
      .b[data-variant="secondary"]:active:not(:disabled) { background: ${pressed}; }
      .late:active { background: ${pressed}; }
      .late:hover { background: var(--color-surface-hover); }
      .s img:hover { background: var(--color-surface-hover-filled); }
      .s[data-open] img:active { filter: brightness(var(--filter-image-pressed)); }
      .p[data-x]:hover { filter: brightness(1.1); }
      .p:active { background: var(--color-surface-selected); filter: brightness(var(--filter-image-pressed)); }
      .unused { cursor: pointer; }
      .unused:active { --unused: ${pressed}; }
    `;
    expect(pressedViolations(css, "x.css", images(".s img", ".p"))).toEqual([
      "x.css: .v[data-x]:hover hides the press of .v; no :active that holds with it paints a pressed token over it",
      'x.css: .b[data-variant="danger"]:hover:not(:disabled) hides the press of .b; no :active that holds with it paints a pressed token over it',
      "x.css: .late:hover hides the press of .late; no :active that holds with it paints a pressed token over it",
      "x.css: .s img:hover hides the press of .s img; no :active that holds with it paints a pressed token over it",
      "x.css: .p[data-x]:hover hides the press of .p; no :active that holds with it paints a pressed token over it",
      violation(".unused"),
    ]);
  });

  it("accepts a press that outranks each state, comes after an equal one, lies over it, or rules it out", () => {
    const css = `
      .b:hover:not(:disabled) { background: var(--color-surface-hover); }
      .b[data-variant="secondary"]:hover:not(:disabled) { background: var(--color-surface-selected); }
      .b:active:not(:disabled) { background: color-mix(in srgb, var(--color-text-primary) calc(var(--opacity-tint-pressed) * 100%), var(--color-surface-hover)); }
      .b[data-variant="secondary"]:active:not(:disabled) { --tint: color-mix(in srgb, var(--color-text-primary) calc(var(--opacity-tint-pressed) * 100%), var(--color-surface-selected)); background: var(--tint); }
      .item[data-active] { background: var(--color-surface-selected); }
      .item:active { background: color-mix(in srgb, var(--color-text-primary) calc(var(--opacity-tint-pressed) * 100%), var(--color-surface-selected)); }
      .thumb[data-x]:hover { background: var(--color-surface-hover); }
      .thumb:active { filter: brightness(var(--filter-image-pressed)); }
      .row:hover { background: var(--color-surface-hover); }
      .row:active:not([data-static]) { background: color-mix(in srgb, var(--color-text-primary) calc(var(--opacity-tint-pressed) * 100%), var(--color-surface-hover)); }
      .row[data-static]:hover { background: transparent; }
    `;
    expect(pressedViolations(css, "x.css", images(".thumb"))).toEqual([]);
  });

  it("darkens by filter.imagePressed only an image control, and draws each paint from its own token", () => {
    const css = `
      .button:hover:not(:disabled) { background: var(--color-surface-hover); }
      .button:active:not(:disabled) { filter: brightness(var(--filter-image-pressed)); }
      .swapped { cursor: pointer; }
      .swapped:active { background: var(--filter-image-pressed); filter: var(--opacity-tint-pressed); }
      .open { cursor: zoom-in; }
      .open:active:not(:disabled) { filter: brightness(var(--filter-image-pressed)); }
    `;
    expect(pressedViolations(css, "x.css", images(".open", ".swapped"))).toEqual([
      violation(".button"),
      "x.css: .swapped answers the pointer but shows no press from opacity.tint.pressed or filter.imagePressed",
    ]);
  });

  it("reads a press or a hover written nested, as CSS resolves it", () => {
    const css = `
      .row {
        cursor: pointer;
        &:active { background: color-mix(in srgb, var(--color-text-primary) calc(var(--opacity-tint-pressed) * 100%), transparent); }
      }
      .bare { &:hover { background: var(--color-surface-hover); } }
    `;
    expect(pressedViolations(css, "x.css")).toEqual([violation(".bare")]);
  });

  it("names a stylesheet it cannot read rather than passing it", () => {
    expect(pressedViolations(".a { cursor: pointer", "x.css")).toEqual([
      "x.css: cannot read the stylesheet: Unclosed block",
    ]);
  });

  it("weighs a selector as the cascade does", () => {
    expect(specificity('.segment:hover:not(:disabled, [aria-pressed="true"])')).toEqual([0, 3, 0]);
    expect(specificity(".chip select:hover")).toEqual([0, 2, 1]);
    expect(specificity(":where(.a) .b::before")).toEqual([0, 1, 1]);
    expect(specificity("#a .b")).toEqual([1, 1, 0]);
  });

  it("names the element a selector styles by its class, or by its tag under its ancestors", () => {
    expect(elementOf(".chip[data-edgeless] .open:hover:not(:disabled)")).toBe(".open");
    expect(elementOf('.chip[data-x="a b"]:hover > select:active')).toBe(".chip select");
    expect(elementOf(":root")).toBeUndefined();
  });

  it("splits selectors only outside brackets, parentheses, and quotes", () => {
    expect(splitOutside('.a:not(:disabled, [x="1, 2"]), .b .c', /,/u)).toEqual([
      '.a:not(:disabled, [x="1, 2"])',
      ".b .c",
    ]);
    expect(splitOutside('.a[x="p q"] > .b:not(.c .d)', /[\s>+~]/u)).toEqual([
      '.a[x="p q"]',
      ".b:not(.c .d)",
    ]);
  });

  it("reads a backslash as escaping the character after it", () => {
    expect(splitOutside('content: "\\";"; color: red', /;/u)).toEqual([
      'content: "\\";"',
      "color: red",
    ]);
    expect(splitOutside(".a\\(b, .c", /,/u)).toEqual([".a\\(b", ".c"]);
    expect(topLevel('.a[x="\\"]"] .b')).toBe('.a[__"___"] .b');
    expect(topLevel(".a\\(b .c")).toBe(".a\\(b .c");
  });
});
