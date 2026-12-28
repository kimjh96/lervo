import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const source = (path: string) => readFile(join(import.meta.dirname, "..", path), "utf8");
const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//gu, "");

describe("the sidebar footer's place", () => {
  // The owner chose no line between the list and the footer (choice B, 2026-12-04): the list's
  // bottom fade ends where the footer starts (ADE design patterns, "Sidebar footer notices").
  it("draws no line between the list and the footer", async () => {
    const stylesheets = await Promise.all([
      source("src/features/connection/view/FooterNotices/FooterNotices.module.css"),
      source("src/app/Frame/Frame.module.css"),
    ]);
    for (const css of stylesheets.map(withoutComments))
      for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/gu))
        if (/\.footer\b/u.test(selector ?? ""))
          expect(body, `${selector?.trim()} draws a line`).not.toMatch(
            /border(?:-block-start|-top)?\s*:/u,
          );
  });
});
