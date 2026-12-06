import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The surface check is a plain build script without type declarations.
import {
  checkSurfaces,
  scriptViolations,
  stylesheetViolations,
} from "../scripts/check-surfaces.mjs";

const glass =
  "background: var(--color-surface-floating); backdrop-filter: blur(var(--glass-overlay-blur)); box-shadow: var(--shadow-menu);";

describe("the surface check", () => {
  it("finds every floating surface in the shared components and no drawn box", async () => {
    expect(await checkSurfaces(join(import.meta.dirname, ".."))).toEqual([]);
  });

  it("rejects a floating surface a feature builds itself", () => {
    const file = "src/features/conversation/view/Popover.module.css";
    expect(
      stylesheetViolations(
        `.place { position: fixed; z-index: var(--stack-overlay); }\n.popover { ${glass} }\n` +
          ".list { background: var(--color-surface-opaque); box-shadow: var(--shadow-menu); }",
        file,
      ),
    ).toEqual([
      `${file}: .place stands over the window outside src/ui/; compose a shared component`,
      `${file}: .popover builds a floating surface outside src/ui/; compose a shared component`,
      `${file}: .list builds a floating surface outside src/ui/; compose a shared component`,
    ]);
    expect(
      stylesheetViolations(`.menu { ${glass} position: fixed; }`, "src/ui/Menu.module.css"),
    ).toEqual([]);
  });

  it("rejects a portal into the body outside the shared components", () => {
    const source = "return createPortal(<div />, document.body);";
    expect(scriptViolations(source, "src/features/a/view/A.tsx")).toEqual([
      "src/features/a/view/A.tsx: lifts an element into the body outside src/ui/; compose a shared component",
    ]);
    expect(scriptViolations(source, "src/ui/Sheet.tsx")).toEqual([]);
  });

  it("rejects a box drawn around a surface, and lets a transparent border or a divider pass", () => {
    const file = "src/ui/Card.module.css";
    expect(
      stylesheetViolations(
        ".peer { border: 1px solid var(--color-border-subtle); border-radius: var(--radius-lg); }\n" +
          ".ghost { border: 1px dashed var(--color-border-default); }\n" +
          ".button { border: 1px solid transparent; }\n" +
          ".header { border-block-end: 1px solid var(--color-border-subtle); }\n" +
          ".plain { border: 0; }",
        file,
      ),
    ).toEqual([
      `${file}: .peer draws a box; part it from the window by fill and light (ADE craft rules, 2)`,
      `${file}: .ghost draws a box; part it from the window by fill and light (ADE craft rules, 2)`,
    ]);
  });

  it("fails when the shared directory it names is gone, as when the design system moves", async () => {
    const root = await mkdtemp(join(tmpdir(), "surfaces-"));
    await mkdir(join(root, "src"));
    expect(await checkSurfaces(root)).toEqual([
      "src/ui/: named by the surface check but missing; move the check with it",
      "src/app/launch.css: named by the surface check but missing; move the check with it",
    ]);
  });
});
