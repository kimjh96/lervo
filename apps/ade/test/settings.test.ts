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
      "x.css: .caret moves transform on the control color duration",
      "x.css: .wait moves over wait, which reduced motion keeps",
      "x.css: .breath loops on without a stop under reduced motion",
    ]);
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
