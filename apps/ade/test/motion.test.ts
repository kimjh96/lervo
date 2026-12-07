import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The motion check is a plain build script without type declarations.
import {
  checkMotion,
  glassMarkViolations,
  motionViolations,
  opacityParts,
} from "../scripts/check-motion.mjs";

describe("the motion check", () => {
  it("finds no violation in the interface's stylesheets", async () => {
    expect(await checkMotion(join(import.meta.dirname, "../../.."))).toEqual([]);
  });

  it("rejects an arrival or a leaving that could pop in or drop out", () => {
    const css = `
      .a { animation: global(lervo-appear) var(--motion-duration-change) var(--motion-easing-standard); }
      .b { animation: lervo-leave var(--motion-duration-exit) var(--motion-easing-exit) forwards; }
      .c { animation: global(lervo-arrive) var(--motion-duration-enter) var(--motion-easing-fade); }
      .d { animation: global(lervo-leave) var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
    `;
    expect(motionViolations(css, "x.css")).toEqual([
      "x.css: an arrival runs over something other than enter on the fade easing",
      "x.css: a leaving runs over something other than leave or change on the fade easing",
    ]);
  });

  it("lets only the scroll edges' mask lengths move among custom properties", () => {
    const css = `
      .a { transition: --scroll-edge-top var(--motion-duration-change) var(--motion-easing-fade); }
      .b { transition: --row-height var(--motion-duration-change) var(--motion-easing-fade); }
    `;
    expect(motionViolations(css, "x.css")).toEqual(["x.css: transition moves --row-height"]);
  });

  it("lets a registered number move only while every stylesheet reads it inside an opacity", () => {
    const registered = (name: string) =>
      `@property ${name} { syntax: "<number>"; inherits: false; initial-value: 0; }`;
    const ring = `
      ${registered("--base")} ${registered("--wave")} ${registered("--depth")}
      .a { opacity: calc(var(--base) * (1 - var(--depth) * var(--wave)));
        transition: --base var(--motion-duration-leave) var(--motion-easing-fade); }
      @keyframes wave { from { --wave: 0; } to { --wave: 1; } }
    `;
    const parts = opacityParts([ring, ".b { --depth: 0.4; }"]);
    expect([...parts].sort()).toEqual(["--base", "--depth", "--wave"]);
    expect(motionViolations(ring, "x.css", parts)).toEqual([]);
    // Once one stylesheet reads a number in a width, it moves layout, so it may not move.
    const wide = opacityParts([ring, ".c { width: calc(var(--wave) * 1px); }"]);
    expect(motionViolations(ring, "x.css", wide)).toEqual([
      "x.css: @keyframes wave animates --wave",
      "x.css: @keyframes wave animates --wave",
    ]);
    // An unregistered property cannot be interpolated, so it is no part either.
    expect(opacityParts([".d { opacity: var(--free); }"]).size).toBe(0);
  });

  it("rejects literal durations and easings, layout transitions, and layout keyframes", () => {
    const css = `
      .a { transition: width 200ms ease; }
      .b { animation: grow var(--motion-duration-enter) linear; }
      @keyframes grow { from { height: 0; } to { opacity: 1; } }
      .ok { transition: background-color var(--motion-duration-change) var(--motion-easing-standard); }
    `;
    expect(motionViolations(css, "x.css")).toEqual([
      "x.css: transition uses a duration that is not a motion token",
      "x.css: transition uses an easing that is not a motion token",
      "x.css: transition moves width",
      "x.css: animation uses an easing that is not a motion token",
      "x.css: @keyframes grow animates height",
    ]);
  });

  it("names only patterns of the motion catalog in motion comments", async () => {
    const root = join(import.meta.dirname, "../../..");
    const catalog = await readFile(
      join(root, "docs/specifications/execution/product-surfaces/ade-motion.md"),
      "utf8",
    );
    const patterns = new Set(
      [...catalog.matchAll(/^\| ([A-Z][^|]*?) +\|/gmu)].map((match) => match[1]),
    );
    const named: string[] = [];
    for (const directory of ["apps/ade/src/features", "apps/ade/src/app", "packages/ui/src"])
      for (const entry of await readdir(join(root, directory), { recursive: true }))
        if (String(entry).endsWith(".tsx")) {
          const text = await readFile(join(root, directory, String(entry)), "utf8");
          // A motion comment starts with its pattern, as the lint rule reads it.
          for (const match of text.matchAll(/\/\*\s*motion:\s*([^*]+?)\s*\*\//gu))
            named.push(match[1] ?? "");
        }
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((name) => !patterns.has(name))).toEqual([]);
  });

  it("rejects fading in an element with a backdrop blur, and allows fading its content", () => {
    const css = `
      .panel { backdrop-filter: blur(var(--glass-overlay-blur)); animation: panel-open var(--motion-duration-change) var(--motion-easing-standard); }
      @keyframes panel-open { from { opacity: 0; transform: scale(0.98); } }
      .sheet { backdrop-filter: blur(var(--glass-overlay-blur)); animation: sheet-rise var(--motion-duration-change) var(--motion-easing-standard); }
      @keyframes sheet-rise { from { transform: scale(0.98); } }
      .content { animation: global(lervo-appear) var(--motion-duration-enter) var(--motion-easing-fade); }
      .pill { backdrop-filter: blur(var(--glass-overlay-blur)); animation: global(lervo-appear) var(--motion-duration-enter) var(--motion-easing-fade); }
    `;
    expect(motionViolations(css, "x.css")).toEqual([
      "x.css: .panel fades in an element with a backdrop blur",
      "x.css: .pill fades in an element with a backdrop blur",
    ]);
  });

  it("lets a glass surface close by its glass, and rejects one that closes by its opacity", () => {
    const css = `
      .menu { background: var(--color-surface-floating); backdrop-filter: blur(var(--glass-overlay-blur)); }
      .menu[data-closing] { animation: sink var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      @keyframes sink { to { opacity: 0; transform: scale(var(--motion-scale)); } }
      .sheet { background: var(--color-surface-floating); backdrop-filter: blur(var(--glass-overlay-blur)); }
      .backdrop[data-closing] .sheet { animation: global(lervo-glass-close) var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      @keyframes glass-close { to { background-color: transparent; box-shadow: none; backdrop-filter: blur(0); } }
      @keyframes tint { to { background-color: transparent; } }
    `;
    expect(motionViolations(css, "x.css")).toEqual([
      "x.css: @keyframes tint animates background-color",
      "x.css: .menu[data-closing] closes a glass surface by its opacity",
    ]);
  });

  it("rejects glass drawn in a view without the mark its crossing keeps whole", () => {
    const css = `
      .card { border-radius: var(--radius-xl); }
      .card[data-surface="floating"] { backdrop-filter: blur(var(--glass-overlay-blur)); }
      .pill { backdrop-filter: blur(var(--glass-overlay-blur)); }
      .label { color: var(--color-text-primary); }
    `;
    const read = (path: string) => (path === "/x/Card.module.css" ? css : undefined);
    const card = `
      import styles from "./Card.module.css";
      export const Card = (props) => (
        <form className={styles.card} data-glass={props.floating ? "" : undefined}>
          <button className={styles.pill} onClick={() => { if (a > b) go(); }}>
            <span className={styles.label}>Go</span>
          </button>
        </form>
      );
    `;
    expect(glassMarkViolations(card, "/x/Card.tsx", read)).toEqual([
      "/x/Card.tsx: <button> styled .pill draws glass without data-glass",
    ]);
    const portaled = `createPortal(${card}, document.body)`;
    expect(glassMarkViolations(portaled, "/x/Card.tsx", read)).toEqual([]);
  });
});
