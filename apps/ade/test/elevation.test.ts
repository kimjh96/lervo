import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The elevation check is a plain build script without type declarations.
import { checkElevation, elevationViolations } from "../scripts/check-elevation.mjs";

const glass =
  "background: var(--color-surface-floating); backdrop-filter: blur(var(--glass-overlay-blur)) saturate(var(--glass-overlay-saturate));";

describe("the elevation check", () => {
  it("finds every surface on its layer's shadow", async () => {
    expect(await checkElevation(join(import.meta.dirname, ".."))).toEqual([]);
  });

  it("rejects a window on a menu's shadow, a menu on a window's, and glass with neither", () => {
    expect(
      elevationViolations(
        `.sheet { ${glass} box-shadow: var(--shadow-menu); }`,
        "src/ui/Sheet.module.css",
      ),
    ).toEqual(["src/ui/Sheet.module.css: .sheet is a window over the app but takes shadow.menu"]);
    expect(
      elevationViolations(
        `.menu { ${glass} box-shadow: var(--shadow-window); }\n.pill { ${glass} }`,
        "src/ui/Menu.module.css",
      ),
    ).toEqual([
      "src/ui/Menu.module.css: .menu is a menu's kind of surface but takes shadow.window",
      "src/ui/Menu.module.css: .pill floats on glass without its layer's shadow",
    ]);
  });

  it("rejects a surface over the window that does not take its layer from the stacking tokens", () => {
    expect(
      elevationViolations(
        ".backdrop { position: fixed; inset: 0; }\n.dock { position: absolute; z-index: 5; }",
        "src/ui/Sheet.module.css",
      ),
    ).toEqual([
      "src/ui/Sheet.module.css: .backdrop floats over the window without z-index var(--stack-dialog)",
      "src/ui/Sheet.module.css: .dock stacks by 5, not a stacking token",
    ]);
    expect(
      elevationViolations(
        ".menu { position: fixed; z-index: var(--stack-dialog); }",
        "src/ui/PopoverMenu.module.css",
      ),
    ).toEqual([
      "src/ui/PopoverMenu.module.css: .menu floats over the window without z-index var(--stack-overlay)",
    ]);
  });
});
