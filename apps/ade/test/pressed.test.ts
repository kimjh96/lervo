import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The pressed check is a plain build script without type declarations.
import {
  checkPressed,
  elementOf,
  pressedViolations,
  splitOutside,
} from "../scripts/check-pressed.mjs";

const violation = (name: string) =>
  `x.css: ${name} answers the pointer but shows no press from opacity.tint.pressed or filter.imagePressed`;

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
      .chip select:hover:not(:disabled) { background: var(--color-surface-hover-filled); }
      .chip[data-open] select:active { filter: brightness(var(--filter-image-pressed)); }
    `;
    expect(pressedViolations(css, "x.css")).toEqual([]);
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
});
