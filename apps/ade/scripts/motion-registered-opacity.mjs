// The registered numbers an opacity is made of, and the refusal of every such opacity: WebKit animates
// a registered number on the main thread, so a mark that breathes by one makes a rendering update of
// every frame (ADE motion, "Performance").

import { readSheet } from "./stylesheet-read.mjs";

/** The black of a mask at a registered strength: the opacity of what the mask shows there. */
const MASK_ALPHA = /rgb\(\s*0 0 0 \/ var\(\s*--[\w-]+\s*\)\s*\)/gu;

/**
 * The registered numbers an opacity is made of, such as a scroll edge's strength: each is an
 * `@property` of `<number>` syntax that every stylesheet reads only inside an opacity, as the alpha of
 * a mask's black, which is the opacity of what the mask shows there (ADE motion, "Scroll edges"), or
 * inside another such number. They move as the opacity they make, so a transition may move them; a
 * keyframe may not, since a loop of one makes a rendering update of every frame.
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
 * An opacity in `file` made of a registered number. A mark whose strength changes state while it breathes
 * takes `useStrength` of `@lervo/ui` instead (ADE motion, "Working status"). It reads the stylesheet
 * as `opacityParts` does, so `OPACITY:` or `VAR(` is the opacity CSS draws: reading
 * the source as written let an uppercase opacity breathe on the main thread (Bora on #1428).
 */
export function mainThreadOpacityViolations(css, file, parts) {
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
