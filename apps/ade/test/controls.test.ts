import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The control check is a plain build script without type declarations.
import { checkControls, disabledViolations, heldViolations } from "../scripts/check-controls.mjs";

describe("the disabled control check", () => {
  it("finds no disabled control that looks as if it could act", async () => {
    expect(await checkControls(join(import.meta.dirname, "../../.."))).toEqual([]);
  });

  it("rejects a disabled control that keeps its strength or lights up under the pointer", () => {
    const css = `
      .secondary:hover { background: var(--color-surface-selected); }
      .primary:hover:not(:disabled) { background: var(--color-accent); }
      .primary:disabled { opacity: var(--opacity-disabled); }
      .arrow:disabled { opacity: 0; }
    `;
    expect(disabledViolations(css, "x.css", "secondary")).toEqual([
      "x.css: .secondary does not dim when disabled",
      "x.css: .secondary:hover changes under the pointer while disabled",
    ]);
    expect(disabledViolations(css, "x.css", "primary")).toEqual([]);
    expect(disabledViolations(css, "x.css", "arrow")).toEqual([]);
  });

  it("reads a dim or a hover written nested, as CSS resolves it", () => {
    const css = `
      .nested { &:disabled { opacity: var(--opacity-disabled); } }
      .lit { padding: 0; &:hover { background: var(--color-surface-hover); } }
    `;
    expect(disabledViolations(css, "x.css", "nested")).toEqual([]);
    expect(disabledViolations(css, "x.css", "lit")).toEqual([
      "x.css: .lit does not dim when disabled",
      "x.css: .lit:hover changes under the pointer while disabled",
    ]);
  });

  it("reads a selector list inside :not() as one guard", () => {
    const css = `
      .held:disabled, .lit:disabled { opacity: var(--opacity-disabled); }
      .held:hover:not(:disabled, [aria-checked="true"]) { background: var(--color-surface-hover); }
      .lit:hover:not([aria-checked="true"], .other) { background: var(--color-surface-hover); }
    `;
    expect(disabledViolations(css, "x.css", "held")).toEqual([]);
    expect(disabledViolations(css, "x.css", "lit")).toEqual([
      'x.css: .lit:hover:not([aria-checked="true"], .other) changes under the pointer while disabled',
    ]);
  });

  it("names a stylesheet it cannot read rather than passing it", () => {
    expect(disabledViolations(".a { opacity: 0", "x.css", "a")).toEqual([
      "x.css: cannot read the stylesheet: Unclosed block",
    ]);
    expect(heldViolations(".a { opacity: 0", "x.css")).toEqual([
      "x.css: cannot read the stylesheet: Unclosed block",
    ]);
  });
});

describe("the held control check", () => {
  it("rejects a held look, flat or nested, and passes a hover that holds while pressed", () => {
    const css = `
      .flat:active:not(:disabled) { background: var(--color-surface-selected); }
      .nested { cursor: pointer; &:active { filter: brightness(0.9); } }
      .hover:hover:not(:disabled) { background: var(--color-surface-hover); }
      .activeLook[data-active] { background: var(--color-surface-selected); }
    `;
    expect(heldViolations(css, "x.css")).toEqual([
      "x.css: .flat:active:not(:disabled) styles a held control, which keeps its hover",
      "x.css: .nested:active styles a held control, which keeps its hover",
    ]);
  });
});
