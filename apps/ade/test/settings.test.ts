import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The settings check is a plain build script without type declarations.
import {
  checkSettings,
  motionSettingViolations,
  scriptViolations,
  transparencyViolations,
} from "../scripts/check-settings.mjs";

const instant = new Set(["change", "enter", "leave"]);

describe("the OS settings check", () => {
  it("finds no violation in the interface's stylesheets", async () => {
    expect(await checkSettings(join(import.meta.dirname, "../../.."))).toEqual([]);
  });

  it("rejects glass that would stay translucent under reduced transparency", () => {
    const css = `
      .own { background: var(--color-surface-floating); backdrop-filter: blur(var(--glass-overlay-blur)) saturate(var(--glass-overlay-saturate)); }
      .wrong-blur { backdrop-filter: blur(12px); }
      .wrong-fill { background: var(--color-surface-input); backdrop-filter: blur(var(--glass-overlay-blur)) saturate(var(--glass-overlay-saturate)); }
      .mixed { background: color-mix(in srgb, var(--color-surface-floating) 80%, transparent); backdrop-filter: blur(var(--glass-overlay-blur)) saturate(var(--glass-overlay-saturate)); }
      .backdrop { backdrop-filter: blur(var(--glass-backdrop-blur)) saturate(var(--glass-overlay-saturate)); }
      .flat { background: var(--color-surface-floating); backdrop-filter: blur(var(--glass-backdrop-blur)) saturate(var(--glass-overlay-saturate)); }
      .veil { background: color-mix(in srgb, var(--glass-tint-color) 35%, transparent); }
      .token-veil { background: color-mix(in srgb, var(--glass-tint-color) calc(var(--glass-veil-dialog) * 100%), transparent); }
      @keyframes blur-in { from { backdrop-filter: blur(0) saturate(1); } }
      @media (prefers-reduced-transparency: reduce) { .own { background: var(--color-surface-opaque); } }
    `;
    expect(transparencyViolations(css, "x.css")).toEqual([
      "x.css: handles reduced transparency itself; the glass tokens turn opaque on their own",
      "x.css: .wrong-blur blurs with something other than glass",
      "x.css: .wrong-fill fills glass with var(--color-surface-input)",
      "x.css: .mixed fills glass with color-mix(in srgb, var(--color-surface-floating) 80%, transparent)",
      "x.css: .flat puts the backdrop's blur under a surface; a surface takes the overlay glass",
      "x.css: mixes the glass tint by a strength that is not a glass token",
    ]);
  });

  it("rejects motion that would still move under reduced motion", () => {
    const css = `
      .caret { transition: transform var(--motion-duration-color) var(--motion-easing-standard); }
      .hover { transition: background-color var(--motion-duration-color) var(--motion-easing-standard), opacity var(--motion-duration-change) var(--motion-easing-standard); }
      .wait { animation: global(lervo-appear) var(--motion-duration-wait) var(--motion-easing-fade); }
      .breath { animation: breathe var(--motion-duration-breathe) var(--motion-easing-breathe) infinite; }
      .sweep { animation: sweep var(--motion-duration-shimmer) var(--motion-easing-shimmer) infinite; }
      @media (prefers-reduced-motion: reduce) { .sweep { animation: none; } }
    `;
    expect(motionSettingViolations(css, "x.css", instant)).toEqual([
      "x.css: .caret moves transform on the color duration",
      "x.css: .wait moves over wait, which reduced motion keeps",
      "x.css: .breath loops on without a stop under reduced motion",
    ]);
  });

  it("lets a reduced-motion block stop only a loop, leaving the rest to the tokens", () => {
    const css = `
      .row { animation: global(lervo-arrive) var(--motion-duration-enter) var(--motion-easing-fade); }
      .caret { transition: transform var(--motion-duration-leave) var(--motion-easing-fade); }
      .field { transition: background-color var(--motion-duration-color) var(--motion-easing-standard); }
      .dot { animation: breathe var(--motion-duration-breathe) var(--motion-easing-breathe) infinite; }
      .tile::after { animation: sweep var(--motion-duration-shimmer) var(--motion-easing-shimmer) infinite; }
      .layer[data-leaving] { animation: global(lervo-leave) var(--motion-duration-leave) var(--motion-easing-fade); }
      @media (prefers-reduced-motion: reduce) {
        .row { animation: none; }
        .caret { transition: none; }
        .field { transition-duration: 0ms; }
        .dot, .tile::after { animation: none; }
        .layer[data-leaving] { visibility: hidden; }
      }
    `;
    expect(motionSettingViolations(css, "x.css", instant)).toEqual([
      "x.css: .row stops an animation that ends under reduced motion, which the tokens own",
      "x.css: .caret stops a transition under reduced motion, which the tokens own",
      "x.css: .field stops a transition under reduced motion, which the tokens own",
    ]);
  });

  it("pairs the color duration with its property across longhands and the rules on one element", () => {
    const css = `
      .split { transition-property: transform; transition-duration: var(--motion-duration-color); }
      .row .remove { transition: transform var(--motion-duration-enter) var(--motion-easing-standard); }
      .row:hover .remove { transition-duration: var(--motion-duration-color); }
      .bare { transition-duration: var(--motion-duration-color); }
      .ring::after { transition: opacity var(--motion-duration-leave) var(--motion-easing-fade), border-color var(--motion-duration-color) var(--motion-easing-standard); }
      .ring[data-shown]::after { transition-duration: var(--motion-duration-enter), var(--motion-duration-color); }
      .tone { transition-property: color, opacity; transition-duration: var(--motion-duration-color); }
      .repeat { transition-property: color, transform; transition-duration: var(--motion-duration-color); }
    `;
    expect(motionSettingViolations(css, "x.css", instant)).toEqual([
      "x.css: .split moves transform on the color duration",
      "x.css: .row:hover .remove moves transform on the color duration",
      "x.css: .bare moves all on the color duration",
      "x.css: .repeat moves transform on the color duration",
    ]);
  });

  it("pairs only lists that meet on an element, in order, repeating the durations", () => {
    const css = `
      .over { transition-property: transform; }
      .over[data-on] { transition-property: color; transition-duration: var(--motion-duration-color); }
      .d .context { transition-property: transform; }
      .context { transition-property: color; transition-duration: var(--motion-duration-color); }
      .cycle { transition-property: color, opacity, transform; transition-duration: var(--motion-duration-color), var(--motion-duration-enter); }
      .late { transition: color var(--motion-duration-color) var(--motion-easing-standard); transition-property: transform; }
      .lend { transition: color var(--motion-duration-color) var(--motion-easing-standard); }
      .lend[data-on] { transition-property: transform; }
      .a .pin { transition-duration: var(--motion-duration-color); }
      .b .pin { transition: transform var(--motion-duration-enter) var(--motion-easing-standard); }
    `;
    expect(motionSettingViolations(css, "x.css", instant)).toEqual([
      "x.css: .d .context moves transform on the color duration",
      "x.css: .cycle moves transform on the color duration",
      "x.css: .late moves transform on the color duration",
      "x.css: .lend[data-on] moves transform on the color duration",
      "x.css: .a .pin moves all on the color duration",
    ]);
  });

  it("weighs ids, classes, and elements, then order, and reads selectors the way the cascade does", () => {
    // A :not() list weighs its heaviest selector, so .f.y comes after an equal weight and wins.
    const css = `
      .c:hover { transition: color var(--motion-duration-color) var(--motion-easing-standard); }
      .c[data-on] { transition-property: transform; }
      #a .i { transition-property: transform; }
      .x.y.z.i { transition: color var(--motion-duration-color) var(--motion-easing-standard); }
      div.e { transition-property: transform; }
      .e { transition: color var(--motion-duration-color) var(--motion-easing-standard); }
      :where(.w) { transition: color var(--motion-duration-color) var(--motion-easing-standard); }
      .w[data-on] { transition-property: transform; }
      .q[data-x="a b"] { transition-property: transform; }
      .q { transition: color var(--motion-duration-color) var(--motion-easing-standard); }
      .m.u { transition: color var(--motion-duration-color) var(--motion-easing-standard); }
      .m.v { transition-property: transform; }
      span.s { transition: color var(--motion-duration-color) var(--motion-easing-standard); }
      div.s[data-on] { transition-property: transform; }
      a.p.r { transition: color var(--motion-duration-color) var(--motion-easing-standard); }
      .p[data-x="a b"] { transition-property: transform; }
      .n[data-x="a,b"] { transition-property: transform; }
      .n { transition: color var(--motion-duration-color) var(--motion-easing-standard); }
      .f:not(.a, .b) { transition-property: transform; }
      .f.y { transition: color var(--motion-duration-color) var(--motion-easing-standard); }
    `;
    expect(motionSettingViolations(css, "x.css", instant)).toEqual([
      "x.css: .c[data-on] moves transform on the color duration",
      "x.css: #a .i moves transform on the color duration",
      "x.css: div.e moves transform on the color duration",
      "x.css: .w[data-on] moves transform on the color duration",
      'x.css: .q[data-x="a b"] moves transform on the color duration',
      "x.css: .m.v moves transform on the color duration",
      'x.css: .n[data-x="a,b"] moves transform on the color duration',
    ]);
  });

  it("takes no class from :where, an attribute's value, a quoted bracket, or a list inside :not", () => {
    const css = `
      .g { transition: color var(--motion-duration-color) var(--motion-easing-standard); }
      :where(.g) { transition-property: transform; }
      .h { transition: color var(--motion-duration-color) var(--motion-easing-standard); }
      .k[data-x=".h"] { transition-property: transform; }
      .t { transition: color var(--motion-duration-color) var(--motion-easing-standard); }
      .u[data-x="a].t"] { transition-property: transform; }
      .o { transition: color var(--motion-duration-color) var(--motion-easing-standard); }
      .v:not(.l, .o) { transition-property: transform; }
    `;
    expect(motionSettingViolations(css, "x.css", instant)).toEqual([]);
  });

  it("rejects script motion that would still wait or move under reduced motion", () => {
    const held = `
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        this.setState({ ghosts: [] });
      }, motion.leaveMs);
      setTimeout(done, leavingMs());
      setTimeout(settle, motion.settleMs);
    `;
    expect(scriptViolations(held, "x.tsx", instant)).toEqual([
      "x.tsx: a timer waits out a moving duration that reduced motion keeps",
    ]);
    expect(
      scriptViolations("element.animate(frames, { duration: 200 });", "y.ts", instant),
    ).toEqual(["y.ts: animates from script without asking for reduced motion"]);
    expect(
      scriptViolations("if (reducedMotion()) return; element.animate(frames);", "z.ts", instant),
    ).toEqual([]);
  });
});
