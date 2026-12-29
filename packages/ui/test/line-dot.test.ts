import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const sheetOf = (name: string) =>
  readFileSync(join(import.meta.dirname, `../src/${name}/${name}.module.css`), "utf8").replace(
    /\/\*[\s\S]*?\*\//gu,
    "",
  );

const rule = (sheet: string, selector: string) =>
  [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
    .filter(([, selectors]) =>
      (selectors ?? "").split(",").some((each) => each.trim() === selector),
    )
    .map(([, , body]) => body)
    .join("");

// A status crosses a still mark and a breathing one in one place. Their strengths add to the
// strength on screen only while both cross on one clock and the breath is never taken off, which
// WebKit would cut in one frame (ADE motion, "Working status"). The motion rules check reads the
// strengths frame by frame; this holds the parts it cannot name.
describe.each([
  ["LineDot", ".dot::before", "change"],
  ["StatusRing", ".light::before", "enter"],
])("%s", (name, still, clock) => {
  const sheet = sheetOf(name);
  const crossing = `opacity var(--motion-duration-${clock}) var(--motion-easing-fade)`;

  it("crosses its still mark and its breath on one clock, and adds their strengths", () => {
    expect(rule(sheet, still)).toContain(crossing);
    expect(rule(sheet, ".breath")).toContain(crossing);
    expect(rule(sheet, ".breath")).toContain("mix-blend-mode: plus-lighter;");
    expect(sheet).toContain("isolation: isolate;");
  });

  it("rests its breath while it is still, and takes it off only under reduced motion", () => {
    expect(rule(sheet, ".breath::after")).toMatch(
      /animation:\s*global\(lervo-breathe\)\s+var\(--motion-duration-breathe\)\s+var\(--motion-easing-breathe\)\s+infinite\s+alternate\s+paused;/u,
    );
    expect(sheet.split("@media (prefers-reduced-motion: reduce)")[0]).not.toContain(
      "animation: none",
    );
  });
});
