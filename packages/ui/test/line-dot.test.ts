import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const rule = (text: string, selector: string) =>
  new RegExp(`(?:^|\\})\\s*${selector}\\s*\\{([^}]*)\\}`, "u").exec(text)?.[1] ?? "";

describe("a status line's dot", () => {
  it("says the line's state with one dot that breathes, stands amber, or stands faint (owner, 2026-12-07)", () => {
    const sheet = readFileSync(
      join(import.meta.dirname, "../src/LineDot/LineDot.module.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    const dot = rule(sheet, "\\.dot");
    expect(dot).toContain("width: var(--size-dot-default);");
    expect(dot).toContain("background: var(--color-status-working);");
    // The strength is the base less the breath, each registered, so a change of state crosses over
    // the change duration from the strength on screen; WebKit cuts it where an animation is taken off.
    expect(sheet).toMatch(/@property --dot-base \{\s*syntax: "<number>";/u);
    expect(sheet).toMatch(/@property --dot-depth \{\s*syntax: "<number>";/u);
    // The breath is the shared `--lervo-breath`, which `motion.css` registers and breathes once.
    expect(sheet).not.toContain("@keyframes");
    expect(dot).toContain(
      "opacity: calc(var(--dot-base) - var(--dot-depth) * var(--lervo-breath));",
    );
    expect(dot).toMatch(/transition:\s*background-color var\(--motion-duration-change\)/u);
    expect(dot).toContain("--dot-base var(--motion-duration-change)");
    expect(dot).toContain("--dot-depth var(--motion-duration-change)");
    // The breath is never taken off the dot: it rests while the dot is still.
    expect(dot).toMatch(
      /animation:\s*global\(lervo-breathe\)\s+var\(--motion-duration-breathe\)\s+var\(--motion-easing-breathe\)\s+infinite\s+alternate\s+paused;/u,
    );
    const working = rule(sheet, '\\.dot\\[data-tone="working"\\]');
    expect(working).toContain("--dot-depth: calc(1 - var(--motion-breathe-min-opacity));");
    expect(working).toContain("animation-play-state: running;");
    expect(working).not.toMatch(/(?:^|[\s;])animation:/u);
    expect(rule(sheet, '\\.dot\\[data-tone="attention"\\]')).toContain(
      "background: var(--color-status-needs-you);",
    );
    expect(rule(sheet, '\\.dot\\[data-tone="background"\\]')).toContain(
      "--dot-base: var(--motion-breathe-min-opacity);",
    );
  });
});
