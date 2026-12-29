import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const rule = (text: string, selector: string) =>
  new RegExp(`(?:^|\\})\\s*${selector}\\s*\\{([^}]*)\\}`, "u").exec(text)?.[1] ?? "";

describe("a status line's dot", () => {
  it("says the line's state with one dot that breathes, stands amber, or leaves its place empty (owner, 2026-12-07)", () => {
    const sheet = readFileSync(
      join(import.meta.dirname, "../src/LineDot/LineDot.module.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    const dot = rule(sheet, "\\.dot");
    expect(dot).toContain("width: var(--size-dot-default);");
    expect(dot).toContain("background: var(--color-status-working);");
    expect(dot).toMatch(/transition:\s*background-color var\(--motion-duration-change\)/u);
    // The breath is the shared opacity loop, which the compositor runs. It starts once the change
    // to it is over, and stands on the strength alone, so a still dot runs no loop at all.
    expect(sheet).not.toContain("@keyframes");
    expect(sheet).not.toContain("@property");
    expect(dot).not.toMatch(/(?:^|[\s;])animation/u);
    expect(rule(sheet, '\\.dot\\[data-strength="breathing"\\]')).toMatch(
      /animation:\s*global\(lervo-breathe-opacity\)\s+var\(--motion-duration-breathe\)\s+var\(--motion-easing-breathe\)\s+var\(--motion-duration-change\)\s+infinite\s+alternate;/u,
    );
    expect(rule(sheet, '\\.dot\\[data-tone="attention"\\]')).toContain(
      "background: var(--color-status-needs-you);",
    );
    expect(rule(sheet, '\\.dot\\[data-strength="none"\\]')).toContain("opacity: 0;");
    // A dot that goes keeps its color until it is gone.
    expect(rule(sheet, '\\.dot\\[data-tone="none"\\]')).toContain(
      "transition-delay: var(--motion-duration-change);",
    );
  });
});
