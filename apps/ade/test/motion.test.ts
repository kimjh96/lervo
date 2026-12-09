import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The motion check is a plain build script without type declarations.
import { checkMotion, glassMarkViolations, motionViolations } from "../scripts/check-motion.mjs";
import {
  SHARED_MOTION,
  sharedKeyframeCopies,
  sharedKeyframes,
} from "../scripts/motion-shared-keyframes.mjs";
// @ts-expect-error The registered opacity check is a plain build script without type declarations.
import {
  mainThreadOpacityViolations,
  opacityParts,
} from "../scripts/motion-registered-opacity.mjs";
// @ts-expect-error The frame cut is a plain build script without type declarations.
import { isCut } from "../scripts/frame-cut.mjs";

/** The stylesheet of the one overlay motion, which may key a blur. */
const OVERLAY = "packages/ui/src/Overlay/Overlay.module.css";

/** The indexes of `values`, one a frame, whose change from the frame before is a cut. */
const cutsOf = (values: readonly number[]) =>
  values.flatMap((value, at) => {
    if (at === 0) return [];
    const earlier = at < 2 ? 0 : Math.abs(values[at - 1]! - values[at - 2]!);
    return isCut(Math.abs(value - values[at - 1]!), earlier) ? [at] : [];
  });

describe("the frame cut", () => {
  it("passes a fade whose change grows from frame to frame", () => {
    expect(cutsOf([1, 0.995, 0.975, 0.935, 0.86, 0.76, 0.66, 0.58, 0.52, 0.5])).toEqual([]);
  });

  it("catches a small cut out of a still value", () => {
    expect(cutsOf([1, 1, 1, 0.9, 0.9])).toEqual([3]);
  });

  it("catches a large cut partway through a fade that already moves", () => {
    // Each frame before it moves more than a third of the cut (Orin, 2026-12-07).
    expect(cutsOf([1, 0.995, 0.975, 0.935, 0.86, 0.75, 0.45, 0.45])).toEqual([6]);
  });

  it("catches a cut more than three times the frame before, below the large cut", () => {
    // 0.12 is under the large cut of 0.2, but six times the 0.02 before it (Orin, 2026-12-07).
    expect(cutsOf([1, 0.99, 0.97, 0.85])).toEqual([3]);
  });
});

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
      .e { animation: lervo-leave var(--motion-duration-enter) var(--motion-easing-fade) forwards; }
      .f { animation: global(lervo-leave) var(--motion-duration-change) var(--motion-easing-fade) forwards; }
    `;
    expect(motionViolations(css, "x.css")).toEqual([
      "x.css: an arrival runs over something other than enter on the fade easing",
      "x.css: a leaving runs over something other than leave or enter on the fade easing",
      "x.css: a leaving runs over something other than leave or enter on the fade easing",
    ]);
  });

  it("lets only the scroll edges' mask lengths move among custom properties", () => {
    const css = `
      .a { transition: --scroll-edge-top var(--motion-duration-change) var(--motion-easing-fade); }
      .b { transition: --row-height var(--motion-duration-change) var(--motion-easing-fade); }
    `;
    expect(motionViolations(css, "x.css")).toEqual(["x.css: transition moves --row-height"]);
  });

  it("lets only @lervo/ui turn a caret, not a view's stylesheet", () => {
    const css = `.caret { transition: transform var(--motion-duration-change) var(--motion-easing-standard); }`;
    const view = "apps/ade/src/features/conversation/view/ToolLine.module.css";
    expect(motionViolations(css, view)).toEqual([
      `${view}: a view turns its own transform; use DisclosureCaret`,
    ]);
    const caret = "packages/ui/src/DisclosureCaret/DisclosureCaret.module.css";
    expect(motionViolations(css, caret)).toEqual([]);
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

  it("lets only a status ring and the status line's dot make their opacity of a registered number", () => {
    // A wait's dot read the shared breath and repainted on the main thread (Bora, #1428).
    const breath = `@property --lervo-breath { syntax: "<number>"; inherits: false; initial-value: 0; }`;
    const dot = `.dot { opacity: calc(1 - 0.6 * var(--lervo-breath)); }`;
    const parts = opacityParts([breath, dot]);
    expect(mainThreadOpacityViolations(dot, "a/FooterNotices.module.css", parts)).toEqual([
      "a/FooterNotices.module.css: opacity reads the registered --lervo-breath, which repaints on the main thread; breathe by opacity keyframes",
    ]);
    expect(
      mainThreadOpacityViolations(dot, "packages/ui/src/StatusRing/StatusRing.module.css", parts),
    ).toEqual([]);
    // The status line's dot changes state while it breathes, as the ring does (ADE motion,
    // "Performance").
    expect(
      mainThreadOpacityViolations(
        dot,
        "apps/ade/src/features/conversation/view/StatusLine.module.css",
        parts,
      ),
    ).toEqual([]);
    // CSS reads property and function names in any case, so the check does too (Bora on #1428).
    for (const written of [
      `.dot { OPACITY: calc(1 - 0.6 * var(--lervo-breath)); }`,
      `.dot { Opacity: calc(1 - 0.6 * VAR(--lervo-breath)); }`,
    ])
      expect(
        mainThreadOpacityViolations(written, "a/FooterNotices.module.css", parts),
      ).toHaveLength(1);
    // An opacity of tokens or literals is the compositor's.
    expect(
      mainThreadOpacityViolations(
        ".dot { opacity: var(--motion-breathe-min-opacity); }",
        "a.css",
        parts,
      ),
    ).toEqual([]);
  });

  it("rejects a keyframe that copies a shared one, whatever it names or moves", () => {
    const shared = sharedKeyframes(`
      @keyframes lervo-breathe { from { --lervo-breath: 0; } to { --lervo-breath: 1; } }
      @keyframes lervo-leave { to { opacity: 0; } }
    `);
    // The status line's dot breathed its own wave, and the menu's rows left by their own fade.
    const copies = `
      @keyframes breathe { from { --dot-wave: 0; } to { --dot-wave: 1; } }
      @KEYFRAMES Fade { TO { OPACITY: 0 } }
      @keyframes half { 0% { --dot-wave: 0; } 100% { --dot-wave: 0.5; } }
      @keyframes dim { to { opacity: 0.5; } }
    `;
    expect(sharedKeyframeCopies(copies, "x.css", shared)).toEqual([
      "x.css: @keyframes breathe copies the shared lervo-breathe; name global(lervo-breathe)",
      "x.css: @keyframes Fade copies the shared lervo-leave; name global(lervo-leave)",
    ]);
    expect(sharedKeyframeCopies(copies, SHARED_MOTION, shared)).toEqual([]);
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

  it("reads past an escaped quote in a value to the declarations after it", () => {
    const css = `
      .x { content: "\\""; backdrop-filter: blur(var(--glass-overlay-blur)); animation: x var(--motion-duration-enter) var(--motion-easing-fade); }
      @keyframes x { from { opacity: 0; } }
    `;
    expect(motionViolations(css, "x.css")).toEqual([
      "x.css: .x fades in an element with a backdrop blur",
    ]);
  });

  it("reads keyframe stops as numbers, so a start or middle written another way still fades in", () => {
    const css = `
      .a { backdrop-filter: blur(var(--glass-overlay-blur)); animation: a var(--motion-duration-enter) var(--motion-easing-fade); }
      @keyframes a { 0.0% { opacity: 0; } to { opacity: 1; } }
      .b { backdrop-filter: blur(var(--glass-overlay-blur)); animation: b var(--motion-duration-enter) var(--motion-easing-fade); }
      @keyframes b { 50% { opacity: 0.5; } }
      .c { backdrop-filter: blur(var(--glass-overlay-blur)); animation: c var(--motion-duration-enter) var(--motion-easing-fade); }
      @keyframes c { 100.0% { opacity: 1; } }
      .d { backdrop-filter: blur(var(--glass-overlay-blur)); }
      .d[data-closing] { animation: d var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      @keyframes d { 100.0% { opacity: 0; } }
      .g { backdrop-filter: blur(var(--glass-overlay-blur)); animation: g var(--motion-duration-enter) var(--motion-easing-fade); }
      @keyframes g { 5E1% { opacity: 0.5; } }
    `;
    expect(motionViolations(css, "x.css")).toEqual([
      "x.css: .a fades in an element with a backdrop blur",
      "x.css: .b fades in an element with a backdrop blur",
      "x.css: .g fades in an element with a backdrop blur",
      "x.css: .d[data-closing] closes a glass surface by its opacity",
    ]);
  });

  it("reads a stop in any case or percentage form, and counts one it cannot read against the glass", () => {
    const closing = (name: string, stops: string) => `
      .${name} { backdrop-filter: blur(var(--glass-overlay-blur)); }
      .${name}[data-closing] { animation: ${name} var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      @keyframes ${name} { FROM { opacity: 1; } ${stops} { opacity: 0; } }
    `;
    const css = [
      closing("upper", "TO"),
      closing("exponent", "1e2%"),
      closing("signed", "+100%"),
      closing("unread", "end"),
      closing("middle", "5e1%"),
    ].join("");
    expect(motionViolations(css, "x.css")).toEqual([
      "x.css: .upper[data-closing] closes a glass surface by its opacity",
      "x.css: .exponent[data-closing] closes a glass surface by its opacity",
      "x.css: .signed[data-closing] closes a glass surface by its opacity",
      "x.css: .unread[data-closing] closes a glass surface by its opacity",
    ]);
  });

  it("reads at-rule, property, and function names in any case and without a vendor prefix", () => {
    const glass = "{ backdrop-filter: blur(var(--glass-overlay-blur)); }";
    const css = `
      .a ${glass} .a[data-closing] { animation: d1 var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      @KEYFRAMES d1 { to { opacity: 0; } }
      .b ${glass} .b[data-closing] { animation: d2 var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      @Keyframes d2 { to { opacity: 0; } }
      .c ${glass} .c[data-closing] { animation: d3 var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      @keyframes d3 { to{OPACITY:0} }
      .d ${glass} .d[data-closing]{ANIMATION:d4 var(--motion-duration-leave) var(--motion-easing-fade) forwards}
      @keyframes d4 { to { opacity: 0; } }
      .e{BACKDROP-FILTER:BLUR(var(--glass-overlay-blur))} .e[data-closing] { animation: d5 var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      @keyframes d5 { to { opacity: 0; } }
      .f ${glass} .f[data-closing] { animation: d6 var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      @-webkit-keyframes d6 { to { opacity: 0; } }
      .g { -webkit-backdrop-filter: blur(var(--glass-overlay-blur)); } .g[DATA-CLOSING] { animation: d7 var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      @keyframes d7 { to { opacity: 0; } }
      .h { transition: OPACITY 200MS LINEAR; }
      .Kept ${glass} .kept[data-closing] { animation: d8 var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      @keyframes d8 { to { opacity: 0; } }
    `;
    expect(motionViolations(css, "x.css")).toEqual([
      "x.css: transition uses a duration that is not a motion token",
      "x.css: transition uses an easing that is not a motion token",
      "x.css: .a[data-closing] closes a glass surface by its opacity",
      "x.css: .b[data-closing] closes a glass surface by its opacity",
      "x.css: .c[data-closing] closes a glass surface by its opacity",
      "x.css: .d[data-closing] closes a glass surface by its opacity",
      "x.css: .e[data-closing] closes a glass surface by its opacity",
      "x.css: .f[data-closing] closes a glass surface by its opacity",
      "x.css: .g[DATA-CLOSING] closes a glass surface by its opacity",
    ]);
    const read = (path: string) =>
      path === "/x/Card.module.css"
        ? ".pill { BACKDROP-FILTER: BLUR(VAR(--glass-overlay-blur)); }"
        : undefined;
    const card = `import styles from "./Card.module.css"; export const Card = () => <b className={styles.pill} />;`;
    expect(glassMarkViolations(card, "/x/Card.tsx", read)).toEqual([
      "/x/Card.tsx: <b> styled .pill draws glass without data-glass",
    ]);
  });

  it("counts a number an opacity reads as the opacity, for glass that fades in or closes", () => {
    const css = `
      .menu { backdrop-filter: blur(var(--glass-overlay-blur)); opacity: var(--q); animation: fadeq var(--motion-duration-enter) var(--motion-easing-fade); }
      @keyframes fadeq { from { --q: 0; } to { --q: 1; } }
      .sheet { backdrop-filter: blur(var(--glass-overlay-blur)); opacity: var(--s); }
      .sheet[data-closing] { animation: sinks var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      @keyframes sinks { to { --s: 0; } }
      .glow { backdrop-filter: blur(var(--glass-overlay-blur)); opacity: var(--s); animation: drift var(--motion-duration-enter) var(--motion-easing-fade); }
      @keyframes drift { to { --s: 1; } }
    `;
    expect(motionViolations(css, "x.css", new Set(["--q", "--s"]))).toEqual([
      "x.css: .menu fades in an element with a backdrop blur",
      "x.css: .sheet[data-closing] closes a glass surface by its opacity",
    ]);
  });

  it("lets a glass surface close by its glass, and rejects one that closes by its opacity", () => {
    const css = `
      .menu { background: var(--color-surface-floating); backdrop-filter: blur(var(--glass-overlay-blur)); }
      .menu[data-closing] { animation: sink var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      @keyframes sink { to { opacity: 0; transform: scale(var(--motion-scale)); } }
      .sheet { background: var(--color-surface-floating); backdrop-filter: blur(var(--glass-overlay-blur)); animation: global(lervo-glass-open) var(--motion-duration-enter) var(--motion-easing-fade); }
      .backdrop[data-closing] .sheet { animation: global(lervo-glass-close) var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      @keyframes glass-close { to { background-color: transparent; box-shadow: none; backdrop-filter: blur(0); } }
      @keyframes tint { to { background-color: transparent; } }
    `;
    expect(motionViolations(css, OVERLAY)).toEqual([
      `${OVERLAY}: @keyframes tint animates background-color`,
      `${OVERLAY}: .menu[data-closing] closes a glass surface by its opacity`,
    ]);
  });

  it("reads a stylesheet's rules as CSS resolves them, nested, escaped, namespaced, or named by a string", () => {
    // Each of these closed a glass by its opacity unseen while the check matched text (Orin, pli_cb33fefb).
    const glass = "backdrop-filter: blur(var(--glass-overlay-blur));";
    const close = (name: string) =>
      `animation: ${name} var(--motion-duration-leave) var(--motion-easing-fade) forwards;`;
    const css = `
      .nested { ${glass} &[data-closing] { ${close("n1")} } }
      @keyframes n1 { to { opacity: 0; } }
      .after { & .label { color: var(--color-text-primary); } ${glass} }
      .after[data-closing] { ${close("n2")} }
      @keyframes n2 { to { opacity: 0; } }
      .valued { ${glass} }
      .valued[data-closing="true"] { ${close("n3")} }
      .spaced[ data-leaving ] { ${close("n3")} }
      .spaced { ${glass} }
      @keyframes n3 { to { opacity: 0; } }
      .named { ${glass} }
      .named[data-closing] { ${close("n4")} }
      @keyframes "n4" { to { opacity: 0; } }
      .\\65 scaped { ${glass} }
      .escaped[data-closing] { animation: \\6e 5 var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      @keyframes n5 { to { o\\70 acity: 0; } }
      .any[*|data-closing] { ${close("n3")} }
      .any { ${glass} }
      .none[|data-leaving] { ${close("n3")} }
      .none { ${glass} }
    `;
    expect(motionViolations(css, "x.css")).toEqual([
      "x.css: .nested[data-closing] closes a glass surface by its opacity",
      "x.css: .after[data-closing] closes a glass surface by its opacity",
      'x.css: .valued[data-closing="true"] closes a glass surface by its opacity',
      "x.css: .spaced[data-leaving] closes a glass surface by its opacity",
      "x.css: .named[data-closing] closes a glass surface by its opacity",
      "x.css: .escaped[data-closing] closes a glass surface by its opacity",
      "x.css: .any[*|data-closing] closes a glass surface by its opacity",
      "x.css: .none[|data-leaving] closes a glass surface by its opacity",
    ]);
  });

  it("reads a selector list and its subject only outside brackets, parentheses, quotes, and comments", () => {
    // Each of these closed a glass by its opacity unseen, or opened one falsely, while the check
    // split a selector at every comma and space and matched one spelling of the closing mark
    // (Orin, pli_cb33fefb).
    const glass = "backdrop-filter: blur(var(--glass-overlay-blur));";
    const fade = "animation: fade var(--motion-duration-leave) var(--motion-easing-fade) forwards;";
    const surface = `background: var(--color-surface-floating); ${glass} animation: global(lervo-glass-open) var(--motion-duration-enter) var(--motion-easing-fade);`;
    const glassClose =
      "animation: global(lervo-glass-close) var(--motion-duration-leave) var(--motion-easing-fade) forwards;";
    const css = `
      .a { ${glass} } .a[data-closing="x y"] { ${fade} }
      .b { ${glass} } .b[data-closing="x" i] { ${fade} }
      .c { ${glass} } .c[data-closing="x" s] { ${fade} }
      .d { ${glass} } .d[data-closing/**/] { ${fade} }
      .e { ${glass} } .e[data-closing="x,y"] { ${fade} }
      .f { ${glass} } .g { ${glass} } :is(.f, .g)[data-closing] { ${fade} }
      @keyframes fade { to { opacity: 0; } }
      .h { ${surface} } .h[data-closing="true"] { ${glassClose} }
      .i { ${surface} } .i[*|data-closing] { ${glassClose} }
      .j { ${surface} } .j[DATA-CLOSING] { ${glassClose} }
      .k { ${surface} } .k[data-open="x,y"] { animation: grow var(--motion-duration-enter) var(--motion-easing-fade); }
      .l { ${glass} } .l[data-closing="a] b"] { ${fade} }
      .m { ${glass} } .m[data-closing='a] b'] { ${fade} }
      @keyframes grow { from { transform: scale(var(--motion-scale)); } }
    `;
    expect(motionViolations(css, "x.css")).toEqual([
      'x.css: .a[data-closing="x y"] closes a glass surface by its opacity',
      'x.css: .b[data-closing="x" i] closes a glass surface by its opacity',
      'x.css: .c[data-closing="x" s] closes a glass surface by its opacity',
      "x.css: .d[data-closing] closes a glass surface by its opacity",
      'x.css: .e[data-closing="x,y"] closes a glass surface by its opacity',
      "x.css: :is(.f, .g)[data-closing] closes a glass surface by its opacity",
      'x.css: .l[data-closing="a] b"] closes a glass surface by its opacity',
      "x.css: .m[data-closing='a] b'] closes a glass surface by its opacity",
      'x.css: .k[data-open="x,y"] opens a glass surface by something other than its glass',
    ]);
  });

  it("reads the animation a rule runs from the declaration that wins, as CSS does", () => {
    // Each faded glass the check missed while it read a rule's first animation (Bora, pli_cb5beead).
    const glass = "backdrop-filter: blur(var(--glass-overlay-blur));";
    const surface = `background: var(--color-surface-floating); ${glass} animation: global(lervo-glass-open) var(--motion-duration-enter) var(--motion-easing-fade);`;
    const close =
      "animation: global(lervo-glass-close) var(--motion-duration-leave) var(--motion-easing-fade) forwards;";
    const out = "out var(--motion-duration-leave) var(--motion-easing-fade) forwards";
    const css = `
      .named { ${surface} }
      .named[data-closing] { ${close} animation-name: out; }
      .after { ${surface} }
      .after[data-closing] { ${close} & .label { color: var(--color-text-primary); } animation: ${out}; }
      .pinned { ${surface} }
      .pinned[data-closing] { animation: ${out} !important; ${close} }
      .reset { ${surface} }
      .reset[data-closing] { animation-name: out; ${close} }
      .blur { ${glass} animation: global(lervo-glass-open) var(--motion-duration-enter) var(--motion-easing-fade); animation-name: in; }
      .custom { ${surface} }
      .custom[data-closing] { animation: ${out}; --menu-animation: none; }
      .property { ${surface} }
      .property[data-closing] { ${close} --panel-animation: ${out}; }
      .still { ${glass} background-color: var(--glass-tint); }
      .still { animation: none !important; }
      .tinted { --panel-backdrop-filter: blur(var(--glass-overlay-blur)); animation: in var(--motion-duration-enter) var(--motion-easing-fade); }
      @keyframes in { from { opacity: 0; } }
      @keyframes out { to { opacity: 0; } }
    `;
    // A custom property whose name ends in "animation" or "backdrop-filter" sets nothing (Bora,
    // pli_cb5beead), and "none !important" runs no animation (Orin, pli_cb33fefb).
    expect(motionViolations(css, "x.css")).toEqual([
      "x.css: .blur fades in an element with a backdrop blur",
      "x.css: .named[data-closing] closes a glass surface by its opacity",
      "x.css: .after[data-closing] closes a glass surface by its opacity",
      "x.css: .pinned[data-closing] closes a glass surface by its opacity",
      "x.css: .custom[data-closing] closes a glass surface by its opacity",
    ]);
  });

  it("runs no animation or transition that only a custom property's value names", () => {
    // The animation and transition reads matched the property's name anywhere in a rule's text, so
    // a custom property whose value held "animation: out" read as closing glass by its opacity, one
    // holding "animation: none" hid the closing that ran, and one holding a transition read as
    // moving a layout property (pli_c35e3ea0).
    const surface =
      "background: var(--color-surface-floating); backdrop-filter: blur(var(--glass-overlay-blur)); animation: global(lervo-glass-open) var(--motion-duration-enter) var(--motion-easing-fade);";
    const close =
      "animation: global(lervo-glass-close) var(--motion-duration-leave) var(--motion-easing-fade) forwards;";
    const out = "out var(--motion-duration-leave) var(--motion-easing-fade) forwards";
    const css = `
      .held { ${surface} }
      .held[data-closing] { ${close} --x: animation: ${out}; }
      .kept { ${surface} }
      .kept[data-closing] { animation: ${out}; --x: animation: none; }
      .slid { --x: transition: width 200ms ease; color: var(--color-text-primary); }
      @keyframes out { to { opacity: 0; } }
    `;
    expect(motionViolations(css, "x.css")).toEqual([
      "x.css: .kept[data-closing] closes a glass surface by its opacity",
    ]);
  });

  it("reads a rule's body whole when a custom property's value holds braces", () => {
    // postcss keeps a custom property's balanced braces as its value, and the stylesheet was written
    // with them raw, so the inner braces read as the rule's body: a transition inside one ran, a
    // transition beside one was lost, and a closing beside one was missed (pli_de1dcdb3).
    const surface =
      "background: var(--color-surface-floating); backdrop-filter: blur(var(--glass-overlay-blur)); animation: global(lervo-glass-open) var(--motion-duration-enter) var(--motion-easing-fade);";
    const inside = `.slid { --x: { transition: width 200ms ease; }; color: var(--color-text-primary); }`;
    const beside = `.s { --x: {}; transition: width 200ms ease; }`;
    const closing = `
      .kept { ${surface} }
      .kept[data-closing] { --x: {}; animation: out var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      @keyframes out { to { opacity: 0; } }
    `;
    expect(motionViolations(inside, "x.css")).toEqual([]);
    expect(motionViolations(beside, "x.css")).toEqual([
      "x.css: transition uses a duration that is not a motion token",
      "x.css: transition uses an easing that is not a motion token",
      "x.css: transition moves width",
    ]);
    expect(motionViolations(closing, "x.css")).toEqual([
      "x.css: .kept[data-closing] closes a glass surface by its opacity",
    ]);
  });

  it("reads backdrop-filter and background only where a rule declares them, in any case", () => {
    // The glass reads matched a property's name anywhere in a rule's text and in lower case only, so
    // a custom property's value made glass, upper case hid it, and "none" counted (pli_34a1e1b5).
    const fade = "animation: in var(--motion-duration-enter) var(--motion-easing-fade);";
    const tint = "background: var(--color-surface-floating);";
    const css = `
      .none { backdrop-filter: none; ${tint} ${fade} }
      .upper { BACKDROP-FILTER: blur(var(--glass-overlay-blur)); Background: var(--color-surface-floating); ${fade} }
      .quoted { --x-backdrop-filter: "backdrop-filter: blur(var(--glass-overlay-blur))"; ${tint} ${fade} }
      .later { --x-background: "background: none"; backdrop-filter: blur(var(--glass-overlay-blur)); ${fade} }
      @keyframes in { from { opacity: 0; } }
      @keyframes up { from { Opacity: 0; background-image: url(data:image/png;base64,AAAA); } }
    `;
    expect(motionViolations(css, "x.css")).toEqual([
      "x.css: @keyframes up animates background-image",
      "x.css: .upper fades in an element with a backdrop blur",
      "x.css: .later fades in an element with a backdrop blur",
      "x.css: .upper opens a glass surface by something other than its glass",
    ]);
  });

  it("reads a keyframe stop's custom property as itself, never as the declaration its value names", () => {
    // A stop whose custom property held "backdrop-filter: blur(0)" keyed a blur on the old read (#1570).
    const css = `
      @keyframes drift { from { --x-backdrop-filter: backdrop-filter: blur(0); opacity: 1; } }
    `;
    expect(motionViolations(css, "packages/ui/src/Sheet/Sheet.module.css")).toEqual([
      "packages/ui/src/Sheet/Sheet.module.css: @keyframes drift animates --x-backdrop-filter",
    ]);
  });

  it("takes no backdrop-filter of none for glass, however it is spaced", () => {
    const css = `
      .plain { backdrop-filter: none; animation: in var(--motion-duration-enter) var(--motion-easing-fade); }
      .tight { backdrop-filter:none; animation: in var(--motion-duration-enter) var(--motion-easing-fade); }
      .wide { backdrop-filter :  NONE ; animation: in var(--motion-duration-enter) var(--motion-easing-fade); }
      .plain[data-closing], .tight[data-closing], .wide[data-closing] { animation: out var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      @keyframes in { from { opacity: 0; } }
      @keyframes out { to { opacity: 0; } }
    `;
    expect(motionViolations(css, "x.css")).toEqual([]);
  });

  it("names a stylesheet it cannot read rather than passing what it skipped", () => {
    expect(motionViolations(".a { color: red; } .b { color: ", "x.css")).toEqual([
      expect.stringMatching(/^x\.css: cannot read the stylesheet: /u),
    ]);
  });

  it("opens a glass surface only as its closing played backwards", () => {
    const css = `
      .menu { background: var(--color-surface-floating); backdrop-filter: blur(var(--glass-overlay-blur)); animation: menu-rise var(--motion-duration-change) var(--motion-easing-standard); }
      @keyframes menu-rise { from { transform: scale(var(--motion-scale)); } }
      .menu[data-closing] { animation: global(lervo-glass-close) var(--motion-duration-leave) var(--motion-easing-fade) forwards; }
      .blur { backdrop-filter: blur(var(--glass-backdrop-blur)); animation: blur-in var(--motion-duration-enter) var(--motion-easing-fade); }
      @keyframes blur-in { from { backdrop-filter: blur(0); } }
    `;
    expect(motionViolations(css, OVERLAY)).toEqual([
      `${OVERLAY}: glass closes by lervo-glass-close but never opens by lervo-glass-open`,
      `${OVERLAY}: .menu opens a glass surface by something other than its glass`,
    ]);
    const mirrored = css.replace(
      "menu-rise var(--motion-duration-change) var(--motion-easing-standard)",
      "global(lervo-glass-open) var(--motion-duration-enter) var(--motion-easing-fade)",
    );
    expect(motionViolations(mirrored, OVERLAY)).toEqual([]);
    const late = css.replace(
      "menu-rise var(--motion-duration-change) var(--motion-easing-standard)",
      "global(lervo-glass-open) var(--motion-duration-change) var(--motion-easing-standard)",
    );
    expect(motionViolations(late, OVERLAY)).toEqual([
      `${OVERLAY}: an arrival runs over something other than enter on the fade easing`,
    ]);
  });

  it("keys a blur only in the shared glass keyframes and the one overlay motion", () => {
    const css = `
      .blur { backdrop-filter: blur(var(--glass-backdrop-blur)); animation: blur-in var(--motion-duration-enter) var(--motion-easing-fade); }
      @keyframes blur-in { from { backdrop-filter: blur(0); } }
    `;
    expect(motionViolations(css, "packages/ui/src/Sheet/Sheet.module.css")).toEqual([
      "packages/ui/src/Sheet/Sheet.module.css: @keyframes blur-in keys a blur; overlays and glass open and close by the shared motion",
    ]);
    expect(motionViolations(css, OVERLAY)).toEqual([]);
    const escaped = `
      .blur { backdrop-filter: blur(var(--glass-backdrop-blur)); animation: blur-in var(--motion-duration-enter) var(--motion-easing-fade); }
      @keyframes blur-in { from { content: "\\""; backdrop-filter: blur(0); } }
    `;
    expect(motionViolations(escaped, "packages/ui/src/Sheet/Sheet.module.css")).toEqual([
      "packages/ui/src/Sheet/Sheet.module.css: @keyframes blur-in keys a blur; overlays and glass open and close by the shared motion",
      "packages/ui/src/Sheet/Sheet.module.css: @keyframes blur-in animates content",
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
