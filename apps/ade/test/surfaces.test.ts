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
// @ts-expect-error The interface source list is a plain build script without type declarations.
import { missingSource } from "../scripts/interface-sources.mjs";

const glass =
  "background: var(--color-surface-floating); backdrop-filter: blur(var(--glass-overlay-blur)); box-shadow: var(--shadow-menu);";

describe("the surface check", () => {
  it("finds every floating surface in the shared components and no drawn box", async () => {
    expect(await checkSurfaces(join(import.meta.dirname, "../../.."))).toEqual([]);
  });

  it("rejects a floating surface a feature builds itself", () => {
    const file = "apps/ade/src/features/conversation/view/Popover.module.css";
    expect(
      stylesheetViolations(
        `.place { position: fixed; z-index: var(--stack-overlay); }\n.popover { ${glass} }\n` +
          ".list { background: var(--color-surface-opaque); box-shadow: var(--shadow-menu); }",
        file,
      ),
    ).toEqual([
      `${file}: .place stands over the window outside packages/ui/src/; compose a shared component`,
      `${file}: .popover builds a floating surface outside packages/ui/src/; compose a shared component`,
      `${file}: .list builds a floating surface outside packages/ui/src/; compose a shared component`,
    ]);
    expect(
      stylesheetViolations(
        `.menu { ${glass} position: fixed; }`,
        "packages/ui/src/Menu/Menu.module.css",
      ),
    ).toEqual([]);
  });

  it("reads a property by its name, not a custom property whose name ends the same", () => {
    // A custom property keeps a value for a var(); it sets nothing itself (pli_13eac43c).
    expect(
      stylesheetViolations(
        ".row { --x-position: fixed; --x-backdrop-filter: blur(4px); position: relative; }",
        "apps/ade/src/features/conversation/view/Row.module.css",
      ),
    ).toEqual([]);
  });

  it("rejects a portal into the body outside the shared components", () => {
    const source = "return createPortal(<div />, document.body);";
    expect(scriptViolations(source, "apps/ade/src/features/a/view/A.tsx")).toEqual([
      "apps/ade/src/features/a/view/A.tsx: lifts an element into the body outside packages/ui/src/; compose a shared component",
    ]);
    expect(scriptViolations(source, "packages/ui/src/Sheet/Sheet.tsx")).toEqual([]);
  });

  it("rejects a box drawn around a surface, and lets a transparent border or a divider pass", () => {
    const file = "packages/ui/src/Card/Card.module.css";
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

  it("rejects a box however its sides and longhands are written", () => {
    const file = "packages/ui/src/Card/Card.module.css";
    const box = (selector: string) =>
      `${file}: ${selector} draws a box; part it from the window by fill and light (ADE craft rules, 2)`;
    expect(
      stylesheetViolations(
        ".sides { border-top: 1px solid var(--color-border-default); border-right: 1px solid var(--color-border-default); border-bottom: 1px solid var(--color-border-default); border-left: 1px solid var(--color-border-default); }\n" +
          ".axes { border-block: 1px solid var(--color-border-subtle); border-inline: 1px solid var(--color-border-subtle); }\n" +
          ".longhands { border-width: 1px; border-style: solid; border-color: var(--color-border-default); }\n" +
          ".styled { border-style: solid; }\n" +
          ".hover:hover { border-color: rgba(0, 0, 0, 0.1); }\n" +
          ".three { border-block: 1px solid var(--color-border-subtle); border-inline-start: 1px solid var(--color-border-subtle); }\n" +
          ".gone { border-style: solid; border-width: 0; }\n" +
          ".none { border-color: var(--color-border-default); border-style: none; }\n" +
          ".drop { border-color: var(--color-accent); }\n" +
          ".state { border: 1px solid var(--color-status-working); }",
        file,
      ),
    ).toEqual([
      box(".sides"),
      box(".axes"),
      box(".longhands"),
      box(".styled"),
      box(".hover:hover"),
    ]);
  });

  it("rejects an outline in a neutral color and keeps the focus ring", () => {
    const file = "packages/ui/src/Card/Card.module.css";
    expect(
      stylesheetViolations(
        ".card { outline: 1px solid var(--color-border-default); }\n" +
          ".parts { outline-style: solid; outline-color: var(--color-text-tertiary); }\n" +
          ".card:focus-visible { outline: var(--focus-ring-width) solid var(--color-accent); }\n" +
          ".plain { outline: none; }\n" +
          ".zero { outline: 0 solid var(--color-border-default); }",
        file,
      ),
    ).toEqual([
      `${file}: .card draws an outline; part it from the window by fill and light (ADE craft rules, 2)`,
      `${file}: .parts draws an outline; part it from the window by fill and light (ADE craft rules, 2)`,
    ]);
  });

  it("rejects a ring a shadow spreads, and keeps the faint inset edge and a mark's ring", () => {
    const file = "packages/ui/src/Card/Card.module.css";
    const ring = (selector: string) =>
      `${file}: ${selector} draws a ring; part it from the window by fill and light (ADE craft rules, 2)`;
    expect(
      stylesheetViolations(
        ".strong { box-shadow: inset 0 0 0 1px var(--color-border-default), var(--shadow-raised); }\n" +
          ".outer { box-shadow: 0 0 0 1px var(--color-border-subtle); }\n" +
          ".text { box-shadow: inset 0 0 0 var(--size-ring-width) var(--color-text-tertiary); }\n" +
          ".raw { box-shadow: 0 0 0 2px rgba(20, 30, 50, 0.1); }\n" +
          ".edge { box-shadow: inset 0 0 0 1px var(--color-border-subtle), var(--shadow-raised); }\n" +
          ".focus { box-shadow: inset 0 0 0 var(--focus-ring-width) var(--color-accent); }\n" +
          ".mention { box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-accent) 12%, transparent); }\n" +
          ".lifted { box-shadow: 0 8px 24px rgba(40, 52, 80, 0.08); }\n" +
          ".flat { box-shadow: inset 0 0 0 0 var(--color-border-default); }",
        file,
      ),
    ).toEqual([ring(".strong"), ring(".outer"), ring(".text"), ring(".raw")]);
  });

  it("rejects a ring or box marked important, or colored through a custom property of its own", () => {
    const file = "packages/ui/src/Card/Card.module.css";
    const breach = (selector: string, what: string) =>
      `${file}: ${selector} draws ${what}; part it from the window by fill and light (ADE craft rules, 2)`;
    expect(
      stylesheetViolations(
        ".loud { box-shadow: 0 0 0 1px var(--color-border-default) !important; }\n" +
          ".own { box-shadow: inset 0 0 0 1px var(--ring); }\n" +
          ".first { box-shadow: var(--ring) 0 0 0 var(--border-width-strong); }\n" +
          ".tint { box-shadow: 0 0 0 var(--space-2) var(--glass-tint-strong); }\n" +
          ".boxed { border: 1px solid var(--ring) !important; }\n" +
          ".edge { box-shadow: inset 0 0 0 1px var(--color-border-subtle) !important; }\n" +
          ".spaced { box-shadow: 0 var(--space-2) var(--space-8) var(--ring); }",
        file,
      ),
    ).toEqual([
      breach(".loud", "a ring"),
      breach(".own", "a ring"),
      breach(".first", "a ring"),
      breach(".tint", "a ring"),
      breach(".boxed", "a box"),
    ]);
  });

  it("reads a shadow's color by its place, so a ring whose spread is any custom property is caught", () => {
    const file = "packages/ui/src/Card/Card.module.css";
    const ring = (selector: string) =>
      `${file}: ${selector} draws a ring; part it from the window by fill and light (ADE craft rules, 2)`;
    expect(
      stylesheetViolations(
        ".hairline { box-shadow: 0 0 0 var(--hairline) var(--color-border-default); }\n" +
          ".layout { box-shadow: inset 0 0 0 var(--layout-x) var(--color-border-default); }\n" +
          ".bare { box-shadow: 0 0 0 var(--hairline); }\n" +
          ".both { box-shadow: var(--ring) 0 0 0 var(--hairline); }\n" +
          ".accent { box-shadow: 0 0 0 var(--hairline) var(--color-accent); }\n" +
          ".blurred { box-shadow: 0 0 var(--hairline) var(--color-border-default); }\n" +
          ".edge { box-shadow: inset 0 0 0 var(--hairline) var(--color-border-subtle); }",
        file,
      ),
    ).toEqual([ring(".hairline"), ring(".layout"), ring(".bare"), ring(".both")]);
  });

  it("keeps a function call whole however deeply it nests", () => {
    const file = "packages/ui/src/Card/Card.module.css";
    expect(
      stylesheetViolations(
        ".deep { box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-border-default) calc(var(--x) * 100%), transparent); }\n" +
          ".mention { box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-accent) calc(var(--x) * 100%), transparent); }\n" +
          ".boxed { border: 1px solid color-mix(in srgb, var(--color-border-default) calc(var(--x) * 100%), transparent); }",
        file,
      ),
    ).toEqual([
      `${file}: .deep draws a ring; part it from the window by fill and light (ADE craft rules, 2)`,
      `${file}: .boxed draws a box; part it from the window by fill and light (ADE craft rules, 2)`,
    ]);
  });

  it("keeps a radio option's ring, a glyph it names with its reason", () => {
    const ring =
      ".mark { box-shadow: inset 0 0 0 var(--size-ring-width) var(--color-text-tertiary); }";
    expect(
      stylesheetViolations(ring, "apps/ade/src/features/conversation/view/QuestionCard.module.css"),
    ).toEqual([]);
    expect(stylesheetViolations(ring, "apps/ade/src/features/a/view/A.module.css")).toHaveLength(1);
  });

  it("fails when the shared directory or a file it names is gone, as when the design system moves", async () => {
    const root = await mkdtemp(join(tmpdir(), "surfaces-"));
    await mkdir(join(root, "apps/ade/src"), { recursive: true });
    await expect(checkSurfaces(root)).rejects.toThrow(missingSource("packages/ui/src/"));
    await mkdir(join(root, "packages/ui/src"), { recursive: true });
    expect(await checkSurfaces(root)).toEqual([
      "apps/ade/src/app/launch.css: named by the surface check but missing; move the check with it",
      "apps/ade/src/features/conversation/view/QuestionCard.module.css: named by the surface check but missing; move the check with it",
    ]);
  });
});
