// The registered numbers an opacity is made of, and the stylesheets that may build an opacity
// from them: WebKit animates such a number on the main thread, so only a mark whose strength
// changes state while it breathes may (ADE motion, "Performance").

import { readSheet } from "./stylesheet-read.mjs";

/** The black of a mask at a registered strength: the opacity of what the mask shows there. */
const MASK_ALPHA = /rgb\(\s*0 0 0 \/ var\(\s*--[\w-]+\s*\)\s*\)/gu;

/**
 * The registered numbers an opacity is made of, such as a status ring's strength and the shared
 * breath (ADE motion, "Working status"): each is an `@property` of `<number>` syntax that every
 * stylesheet reads only inside an opacity, as the alpha of a mask's black, which is the opacity of
 * what the mask shows there (ADE motion, "Scroll edges"), or inside another such number. They move
 * as the opacity they make, so a transition or a keyframe may move them.
 */
export function opacityParts(sheets) {
  const sources = sheets.map((sheet) => readSheet(sheet).source);
  const parts = new Set();
  for (const source of sources)
    for (const [, name] of source.matchAll(
      /@property\s+(--[\w-]+)\s*\{[^}]*syntax\s*:\s*["']<number>["']/gu,
    ))
      parts.add(name);
  // A number read anywhere else, or by a number that is not a part itself, is no part.
  for (let changed = true; changed;) {
    changed = false;
    for (const source of sources)
      for (const [, property, value] of source.matchAll(/(--[\w-]+|[a-z-]+)\s*:\s*([^;{}]+)/gu))
        if (property !== "opacity" && !parts.has(property))
          for (const [, name] of (property === "mask-image"
            ? value.replaceAll(MASK_ALPHA, "")
            : value
          ).matchAll(/var\(\s*(--[\w-]+)/gu))
            changed = parts.delete(name) || changed;
  }
  return parts;
}

/**
 * The stylesheets whose opacity may read a registered number, which WebKit animates on the main
 * thread: a status ring and the status line's dot, whose strength changes state while they breathe
 * (ADE motion, "Performance"). Any other opacity moves by its own keyframes on the compositor.
 */
export const MAIN_THREAD_OPACITY = new Set([
  "packages/ui/src/StatusRing/StatusRing.module.css",
  "packages/ui/src/LineDot/LineDot.module.css",
]);

/**
 * An opacity in `file` made of a registered number, outside the stylesheets allowed one. It reads
 * the stylesheet as `opacityParts` does, so `OPACITY:` or `VAR(` is the opacity CSS draws: reading
 * the source as written let an uppercase opacity breathe on the main thread (Bora on #1428).
 */
export function mainThreadOpacityViolations(css, file, parts) {
  if (MAIN_THREAD_OPACITY.has(file)) return [];
  const { source } = readSheet(css);
  const violations = [];
  for (const [, value] of source.matchAll(/(?:^|[;{\s])opacity\s*:\s*([^;}]+)/gmu))
    for (const [, name] of value.matchAll(/var\(\s*(--[\w-]+)/gu))
      if (parts.has(name))
        violations.push(
          `${file}: opacity reads the registered ${name}, which repaints on the main thread; breathe by opacity keyframes`,
        );
  return violations;
}

/** A rule with nothing nested in it, as `readSheet` writes each: its selectors and its declarations. */
const RULE = /([^{}]+)\{([^{}]*)\}/gu;

/**
 * Each rule that runs an animation in a stylesheet whose opacity reads a registered number, and that
 * does not make its mark a layer of its own. WebKit repaints such an opacity every frame into the
 * layer the mark stands on: a sidebar's ring drew the window's 4 MB tiles again on every frame
 * (ADE motion, "Performance"; pli_6e4f7888).
 */
export function unlayeredBreathViolations(css, file) {
  if (!MAIN_THREAD_OPACITY.has(file)) return [];
  const violations = [];
  for (const [, selector, body] of readSheet(css).source.matchAll(RULE))
    if (
      /(?:^|[;\s])animation-play-state\s*:\s*running/iu.test(body) &&
      !/(?:^|[;\s])will-change\s*:\s*opacity/iu.test(body)
    )
      violations.push(
        `${file}: ${selector.trim()} breathes by a registered number without a layer of its own, so every frame repaints what it stands on; add will-change: opacity`,
      );
  return violations;
}
