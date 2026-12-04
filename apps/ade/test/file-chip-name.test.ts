import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { FileChip } from "../src/ui/FileChip";

describe("a file chip's name", () => {
  // WCAG 2.5.3: a control is named by the words it shows, so whoever reads it out or speaks it to
  // a voice control names it as it is named. The accessibility pass found chips named
  // "report.pdf, in Downloads" while they showed "report.pdf" over "Downloads · 1.2 MB".
  it("is the words it shows, the name and the line under it, without the badge", () => {
    const markup = renderToStaticMarkup(
      createElement(FileChip, {
        name: "report.pdf",
        detail: "Downloads · 1.2 MB",
        badge: "PDF",
        size: "tray",
        onOpen: () => undefined,
      }),
    );
    const open = /<button[^>]*>([\s\S]*?)<\/button>/u.exec(markup);
    expect(open?.[0]).not.toContain("aria-label");
    const words =
      /<span class="[^"]*text[^"]*">([\s\S]*?)<\/span><\/span>/u.exec(markup)?.[0] ?? "";
    expect(words).not.toContain("aria-hidden");
    expect(words).toContain("report.pdf");
    expect(words).toContain("Downloads · 1.2 MB");
    expect(markup).toMatch(/aria-hidden="true">PDF</u);
  });
});
