import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The elevation check is a plain build script without type declarations.
import { checkElevation, elevationViolations } from "../scripts/check-elevation.mjs";

const glass =
  "background: var(--color-surface-floating); backdrop-filter: blur(var(--glass-overlay-blur)) saturate(var(--glass-overlay-saturate));";

describe("the elevation check", () => {
  it("finds every surface on its layer's shadow", async () => {
    expect(await checkElevation(join(import.meta.dirname, "../../.."))).toEqual([]);
  });

  it("rejects a window on a menu's shadow, a menu on a window's, and glass with neither", () => {
    expect(
      elevationViolations(
        `.sheet { ${glass} box-shadow: var(--shadow-menu); }`,
        "packages/ui/src/Sheet/Sheet.module.css",
      ),
    ).toEqual([
      "packages/ui/src/Sheet/Sheet.module.css: .sheet is a window over the app but takes shadow.menu",
    ]);
    expect(
      elevationViolations(
        `.menu { ${glass} box-shadow: var(--shadow-window); }\n.pill { ${glass} }`,
        "packages/ui/src/Menu/Menu.module.css",
      ),
    ).toEqual([
      "packages/ui/src/Menu/Menu.module.css: .menu is a menu's kind of surface but takes shadow.window",
      "packages/ui/src/Menu/Menu.module.css: .pill floats on glass without its layer's shadow",
    ]);
  });

  it("rejects floating glass, or a surface on a floating shadow, with a drawn edge", () => {
    expect(
      elevationViolations(
        `.menu { ${glass} border: 0; box-shadow: var(--shadow-menu); }\n` +
          `.popover { ${glass} border: 1px solid var(--color-border-subtle); box-shadow: var(--shadow-menu); }\n` +
          `.list { background: var(--color-surface-sunken); border-top: 1px solid var(--color-border-default); box-shadow: var(--shadow-menu); }\n` +
          `.row { border-bottom: 1px solid var(--color-border-subtle); }`,
        "packages/ui/src/Menu/Menu.module.css",
      ),
    ).toEqual([
      "packages/ui/src/Menu/Menu.module.css: .popover floats with a drawn edge",
      "packages/ui/src/Menu/Menu.module.css: .list floats with a drawn edge",
    ]);
  });

  it("finds a drawn edge in any rule that styles a floating surface, and a ring in its shadow", () => {
    expect(
      elevationViolations(
        `.menu { ${glass} box-shadow: var(--shadow-menu); }\n` +
          `.menu[data-open] { border: 1px solid var(--color-border-subtle); }\n` +
          `.menu:hover { box-shadow: inset 0 0 0 1px var(--color-border-subtle); }\n` +
          `.menu::before { border-top: 1px solid var(--color-border-subtle); }\n` +
          `.menu:focus-visible { box-shadow: inset 0 0 0 2px var(--color-accent); }\n` +
          `.menu:focus-within { box-shadow: inset 0 0 0 1px var(--color-accent); }\n` +
          `.menu[data-open] { outline: 1px solid var(--color-border-subtle); }\n` +
          `.menu:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }\n` +
          `.menu:has(:focus) { box-shadow: inset 0 0 0 1px var(--color-accent); }\n` +
          `.menu:focus { border: 1px solid var(--color-accent); }\n` +
          `.menu:where(:focus, :not(.x)) { outline: 1px solid var(--color-border-subtle); }\n` +
          `.menu[data-keyboard-focus] { outline: 2px solid var(--color-accent); }\n` +
          `.menu { outline: none; }\n` +
          `.menu .row { border-bottom: 1px solid var(--color-border-subtle); }\n` +
          `[data-glass][data-shared] { box-shadow: 0 0 0 1px var(--color-border-subtle); }`,
        "packages/ui/src/Menu/Menu.module.css",
      ),
    ).toEqual([
      "packages/ui/src/Menu/Menu.module.css: .menu[data-open] floats with a drawn edge",
      "packages/ui/src/Menu/Menu.module.css: .menu:hover floats with a drawn edge",
      "packages/ui/src/Menu/Menu.module.css: .menu::before floats with a drawn edge",
      "packages/ui/src/Menu/Menu.module.css: .menu:focus-within floats with a drawn edge",
      "packages/ui/src/Menu/Menu.module.css: .menu[data-open] floats with a drawn edge",
      "packages/ui/src/Menu/Menu.module.css: .menu:has(:focus) floats with a drawn edge",
      "packages/ui/src/Menu/Menu.module.css: .menu:focus floats with a drawn edge",
      "packages/ui/src/Menu/Menu.module.css: .menu:where(:focus, :not(.x)) floats with a drawn edge",
      "packages/ui/src/Menu/Menu.module.css: .menu[data-keyboard-focus] floats with a drawn edge",
      "packages/ui/src/Menu/Menu.module.css: [data-glass][data-shared] floats with a drawn edge",
    ]);
    // A card that wears the card glass draws no edge of its own (`card-glass`).
    expect(
      elevationViolations(
        `.card[data-surface="input"] { box-shadow: var(--shadow-raised); }\n` +
          `.card[data-keyboard-focus]:has(.field:focus) { outline: 2px solid var(--color-accent); }\n` +
          `.card { border: 1px solid var(--color-border-subtle); }`,
        "packages/ui/src/InputCard/InputCard.module.css",
      ),
    ).toEqual([
      "packages/ui/src/InputCard/InputCard.module.css: .card is a floating card with a drawn edge",
    ]);
  });

  describe("a floating card's glass", () => {
    const file = "packages/ui/src/card-glass/card-glass.module.css";
    const tint = "background: var(--color-surface-floating-card);";
    const blur =
      "backdrop-filter: blur(var(--glass-overlay-blur)) saturate(var(--glass-overlay-saturate));";
    const fill = `${tint} ${blur}`;
    const lift = "box-shadow: var(--shadow-floating-card);";
    const reach =
      "--reach: calc(var(--glass-overlay-blur) * var(--glass-overlay-reach)); " +
      "inset: calc(var(--reach) * -1); clip-path: inset(var(--reach) round var(--radius-xl));";
    const kept = (part: string) =>
      `${file}: ${part} blurs only what lies inside the card; its glass reaches past the edge by glass.overlay.reach`;

    it("is a layer under a card on its own shadow that reaches past the card's edge", () => {
      expect(
        elevationViolations(`.card { ${lift} }\n.card::before { ${fill} ${reach} }`, file),
      ).toEqual([]);
    });

    it("never blurs only what lies inside the card, where WebKit smears a line the edge crosses", () => {
      expect(
        elevationViolations(
          `.own { ${lift} ${fill} }\n` +
            `.card { ${lift} }\n` +
            `.card::before { inset: 0; ${fill} }\n` +
            `.card[data-open]::before { ${fill} ${reach.replace(/clip-path.*$/u, "")} }`,
          file,
        ),
      ).toEqual([kept(".own"), kept(".card::before"), kept(".card[data-open]::before")]);
    });

    it("blurs what lies behind it by the overlay blur", () => {
      const bare = `${file}: .card::before is a floating card without glass.overlay.blur behind it`;
      const drawn = (glass: string) =>
        elevationViolations(`.card { ${lift} }\n.card::before { ${glass} ${reach} }`, file);
      expect(drawn(tint)).toEqual([bare]);
      expect(drawn(`${fill} backdrop-filter: none;`)).toEqual([bare]);
      expect(drawn(`${tint} backdrop-filter: blur(var(--glass-backdrop-blur));`)).toEqual([bare]);
    });

    it("takes its own shadow and no drawn edge", () => {
      expect(
        elevationViolations(
          `.flat::before { ${fill} ${reach} }\n` +
            `.edged { ${lift} border: 1px solid var(--color-border-subtle); }\n` +
            `.edged::before { ${fill} ${reach} }`,
          file,
        ),
      ).toEqual([
        `${file}: .flat::before is a floating card without shadow.floatingCard`,
        `${file}: .edged is a floating card with a drawn edge`,
      ]);
    });

    it("is drawn in one stylesheet, on the floating-card surface", () => {
      const worn = "packages/ui/src/FloatingCard/FloatingCard.module.css";
      expect(
        elevationViolations(`.card { ${lift} }\n.card::before { ${fill} ${reach} }`, worn),
      ).toEqual([`${worn}: .card::before draws a floating card itself; wear the card glass`]);
      expect(elevationViolations(`.card { ${lift} }`, file)).toEqual([
        `${file}: holds a floating card that is not on color.surface.floatingCard`,
      ]);
    });
  });

  it("rejects a surface over the window that does not take its layer from the stacking tokens", () => {
    expect(
      elevationViolations(
        ".backdrop { position: fixed; inset: 0; }\n.dock { position: absolute; z-index: 5; }",
        "packages/ui/src/Overlay/Overlay.module.css",
      ),
    ).toEqual([
      "packages/ui/src/Overlay/Overlay.module.css: .backdrop floats over the window without z-index var(--stack-dialog)",
      "packages/ui/src/Overlay/Overlay.module.css: .dock stacks by 5, not a stacking token",
    ]);
    expect(
      elevationViolations(
        ".menu { position: fixed; z-index: var(--stack-dialog); }",
        "packages/ui/src/PopoverMenu/PopoverMenu.module.css",
      ),
    ).toEqual([
      "packages/ui/src/PopoverMenu/PopoverMenu.module.css: .menu floats over the window without z-index var(--stack-overlay)",
    ]);
  });

  it("rejects the floating surface's fill without its glass", () => {
    expect(
      elevationViolations(
        ".open { background: var(--color-surface-floating); }",
        "packages/ui/src/FileChip/FileChip.module.css",
      ),
    ).toEqual([
      "packages/ui/src/FileChip/FileChip.module.css: .open takes the floating surface without its glass",
    ]);
  });

  it("reads a property by its name, not a custom property whose name ends the same", () => {
    // A custom property keeps a value for a var(); it sets nothing itself (pli_13eac43c).
    const file = "packages/ui/src/PopoverMenu/PopoverMenu.module.css";
    expect(
      elevationViolations(
        ".dock { --x-position: fixed; --x-z-index: 5; position: absolute; }\n" +
          ".fill { background: var(--color-surface-floating); --x-backdrop-filter: blur(4px); }\n" +
          `.pill { ${glass} --x-box-shadow: var(--shadow-menu); }\n` +
          ".layered { z-index: 5; z-index: var(--stack-overlay); }",
        file,
      ),
    ).toEqual([
      `${file}: .fill takes the floating surface without its glass`,
      `${file}: .pill floats on glass without its layer's shadow`,
    ]);
  });

  it("fails on a stylesheet it names that is gone, as when the design system moves", async () => {
    const root = await mkdtemp(join(tmpdir(), "elevation-"));
    await mkdir(join(root, "apps/ade/src"), { recursive: true });
    await mkdir(join(root, "packages/ui/src"), { recursive: true });
    expect(await checkElevation(root)).toContain(
      "packages/ui/src/Sheet/Sheet.module.css: named by the elevation check but missing; move the check with it",
    );
  });
});
