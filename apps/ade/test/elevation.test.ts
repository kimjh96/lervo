import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The elevation check is a plain build script without type declarations.
import { checkElevation, elevationViolations } from "../scripts/check-elevation.mjs";
// @ts-expect-error The shared glass's reader is a plain build script without type declarations.
import { glassWearers } from "../scripts/shared-glass.mjs";

const ROOT = join(import.meta.dirname, "../../..");
const GLASS = "packages/ui/src/glass/glass.module.css";
const MENU = "packages/ui/src/PopoverMenu/PopoverMenu.module.css";
const MENU_CLASS = new Set(["menu"]);

describe("the elevation check", () => {
  it("finds every surface on its layer's shadow", async () => {
    expect(await checkElevation(ROOT)).toEqual([]);
  });

  it("rejects glass and a floating shadow outside the shared glass", () => {
    expect(
      elevationViolations(
        ".menu { backdrop-filter: blur(var(--glass-overlay-blur)); }\n" +
          ".open { background: var(--color-surface-floating); }\n" +
          ".card::before { background-color: var(--color-surface-floating-card); }\n" +
          ".list { box-shadow: var(--shadow-menu); }\n" +
          ".blur { backdrop-filter: blur(var(--glass-backdrop-blur)); }",
        MENU,
      ),
    ).toEqual([
      `${MENU}: .menu draws floating glass itself; wear the shared glass`,
      `${MENU}: .open draws floating glass itself; wear the shared glass`,
      `${MENU}: .card::before draws floating glass itself; wear the shared glass`,
      `${MENU}: .list takes a floating layer's shadow itself; wear the shared glass`,
    ]);
  });

  it("lets the image viewer's picture, a window without glass, take the window's shadow alone", () => {
    const file = "packages/ui/src/ShownImage/ShownImage.module.css";
    expect(elevationViolations(".image { box-shadow: var(--shadow-window); }", file)).toEqual([]);
    expect(elevationViolations(".image { box-shadow: var(--shadow-menu); }", file)).toEqual([
      `${file}: .image is a window over the app but does not take shadow.window`,
    ]);
  });

  it("finds a drawn edge in any rule that styles a floating surface, and a ring in its shadow", () => {
    expect(
      elevationViolations(
        `.menu { border: 0; }\n` +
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
        MENU,
        MENU_CLASS,
      ),
    ).toEqual(
      [
        ".menu[data-open]",
        ".menu:hover",
        ".menu::before",
        ".menu:focus-within",
        ".menu[data-open]",
        ".menu:has(:focus)",
        ".menu:focus",
        ".menu:where(:focus, :not(.x))",
        ".menu[data-keyboard-focus]",
        "[data-glass][data-shared]",
      ].map((part) => `${MENU}: ${part} floats with a drawn edge`),
    );
    // The input card is glass only while it floats; on the window it keeps its raised shadow.
    const card = "packages/ui/src/InputCard/InputCard.module.css";
    expect(
      elevationViolations(
        `.card[data-surface="input"] { box-shadow: var(--shadow-raised); }\n` +
          `.card[data-keyboard-focus]:has(.field:focus) { outline: 2px solid var(--color-accent); }\n` +
          `.card { border: 1px solid var(--color-border-subtle); }`,
        card,
        new Set(["card"]),
      ),
    ).toEqual([`${card}: .card floats with a drawn edge`]);
  });

  it("rejects a surface that scrolls its own glass", () => {
    expect(
      elevationViolations(
        ".menu { overflow-y: auto; }\n.menu .rows { overflow-y: auto; }\n.menu { overflow: visible; }",
        MENU,
        MENU_CLASS,
      ),
    ).toEqual([`${MENU}: .menu scrolls its glass; scroll a part inside it`]);
  });

  it("rejects a state that tints one layer of the glass and not the other", () => {
    const tint = (part: string, fill: string, step = "hover") =>
      `${part} { background: color-mix(in srgb, var(--color-text-primary) calc(var(--opacity-tint-${step}) * 100%), var(--color-surface-floating${fill})); }\n`;
    const both = tint(".menu:hover::before", "") + tint(".menu:hover::after", "-cap");
    expect(elevationViolations(both, MENU, MENU_CLASS)).toEqual([]);
    expect(
      elevationViolations(
        both +
          // The press keeps the cap of the pointer; the drag has no cap; the last has no glass.
          tint(".menu:active::before", "", "pressed") +
          tint(".menu:active::after", "-cap") +
          tint(".menu[data-dropping]::before", "-card") +
          tint(".menu[data-open]::after", "-cap"),
        MENU,
        MENU_CLASS,
      ),
    ).toEqual([
      `${MENU}: .menu:active::before tints the glass, but .menu:active::after does not tint its cap the same`,
      `${MENU}: .menu[data-dropping]::before tints the glass, but .menu[data-dropping]::after does not tint its cap the same`,
      `${MENU}: .menu[data-open]::after tints the cap, but .menu[data-open]::before does not tint its glass`,
    ]);
  });

  it("reads which classes wear the shared glass from the components, at least one", async () => {
    // Each wearer's own stylesheet is checked, so a wearer the check cannot read would pass unseen.
    const found = new Map([
      [
        "/r/packages/ui/src/glass/index.ts",
        'export { default as glassStyles } from "./glass.module.css";',
      ],
      [
        "/r/packages/ui/src/Tip/Tip.tsx",
        'import { glassStyles } from "../glass";\nimport styles from "./Tip.module.css";\n' +
          "export const Tip = () => <Surface className={[glassStyles.menu, styles.tip].join()}><b className={styles.label} /></Surface>;",
      ],
    ]);
    const sourceOf = (module: string) => found.get(`${module}.tsx`) ?? found.get(`${module}.ts`);
    expect(glassWearers("/r", found, sourceOf)).toEqual(
      new Map([["/r/packages/ui/src/Tip/Tip.module.css", new Set(["tip"])]]),
    );
  });

  describe("the shared glass", async () => {
    const css = await readFile(join(ROOT, GLASS), "utf8");
    /** The violations after `from` in the stylesheet as it is becomes `to`. */
    const changed = (from: string, to: string) => {
      expect(css).toContain(from);
      return elevationViolations(css.replace(from, to), GLASS);
    };
    const kinds = ["card", "pill", "menu", "window"];
    const each = (violation: string) => kinds.map((kind) => `${GLASS}: .${kind}${violation}`);

    it("holds as it is", () => {
      expect(elevationViolations(css, GLASS)).toEqual([]);
    });

    it("reaches past the edge, where WebKit smears a line the edge crosses", () => {
      const kept = each(
        "::before blurs only what lies inside the surface; its glass reaches past the edge by glass.overlay.reach",
      );
      expect(changed("inset: calc(var(--glass-reach) * -1);", "inset: 0;")).toEqual(kept);
      expect(changed("clip-path:", "--clip:")).toEqual(kept);
      expect(changed("* var(--glass-overlay-reach)", "* 1")).toEqual(kept);
    });

    it("blurs what lies behind it by the overlay blur, on its own fill", () => {
      expect(
        changed("backdrop-filter: blur(var(--glass-overlay-blur))", "backdrop-filter: blur(0)"),
      ).toEqual(each("::before is glass without glass.overlay.blur behind it"));
      expect(
        changed("var(--color-surface-floating-card)", "var(--color-surface-floating)"),
      ).toEqual([`${GLASS}: .card::before is not on --color-surface-floating-card`]);
    });

    it("caps what comes through it", () => {
      const uncapped = each("::after does not cap what comes through the glass");
      expect(changed("background: var(--color-surface-floating-cap);", "")).toEqual(uncapped);
      expect(changed("mix-blend-mode: var(--glass-overlay-cap-blend);", "")).toEqual(uncapped);
    });

    it("draws no glass on a surface's own box, and each kind takes its depth's shadow", () => {
      expect(
        changed("isolation: isolate;", "backdrop-filter: blur(var(--glass-overlay-blur));"),
      ).toEqual(each(" draws glass on its own box, which smears what its edge crosses"));
      const filled = each(" does not take its own fill away, which would lie behind its glass");
      expect(changed("background: none;", "background: var(--color-surface-floating);")).toEqual(
        filled,
      );
      // A button left alone keeps the grey its browser gives it.
      expect(changed("background: none;", "")).toEqual(filled);
      expect(changed("var(--shadow-window)", "var(--shadow-menu)")).toEqual([
        `${GLASS}: .window floats without its depth's shadow, --shadow-window`,
      ]);
      expect(changed("  border: 0;", "  border: 1px solid var(--color-border-subtle);")).toEqual(
        each(" floats with a drawn edge"),
      );
    });

    it("rejects a kind it does not know", () => {
      expect(elevationViolations(`${css}\n.note { color: inherit; }`, GLASS)).toEqual([
        `${GLASS}: .note is a kind of glass the elevation check does not know`,
      ]);
    });
  });

  it("rejects a surface over the window that does not take its layer from the stacking tokens", () => {
    expect(
      elevationViolations(
        ".backdrop { position: fixed; inset: 0; }\n.dock { position: absolute; z-index: 5; }",
        "packages/ui/src/overlay-motion/overlay-motion.module.css",
      ),
    ).toEqual([
      "packages/ui/src/overlay-motion/overlay-motion.module.css: .backdrop floats over the window without z-index var(--stack-dialog)",
      "packages/ui/src/overlay-motion/overlay-motion.module.css: .dock stacks by 5, not a stacking token",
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

  it("reads a property by its name, not a custom property whose name ends the same", () => {
    // A custom property keeps a value for a var(); it sets nothing itself (pli_13eac43c).
    expect(
      elevationViolations(
        ".menu { --x-position: fixed; --x-z-index: 5; --x-overflow: auto; position: absolute; }\n" +
          ".fill { --x-background: var(--color-surface-floating); --x-box-shadow: var(--shadow-menu); }\n" +
          ".layered { z-index: 5; z-index: var(--stack-overlay); }",
        MENU,
        MENU_CLASS,
      ),
    ).toEqual([]);
  });

  it("fails on a stylesheet it names that is gone, as when the design system moves", async () => {
    const root = await mkdtemp(join(tmpdir(), "elevation-"));
    await mkdir(join(root, "apps/ade/src"), { recursive: true });
    await mkdir(join(root, "packages/ui/src"), { recursive: true });
    expect(await checkElevation(root)).toContain(
      "packages/ui/src/glass/glass.module.css: named by the elevation check but missing; move the check with it",
    );
  });
});
