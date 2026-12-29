// The registered numbers a mask's strengths are made of. They repaint what the mask covers, once
// per change, so they may move; an opacity made of a number may not (ADE motion, "Performance").

import { readSheet } from "./stylesheet-read.mjs";

/** The black of a mask at a registered strength: the opacity of what the mask shows there. */
const MASK_ALPHA = /rgb\(\s*0 0 0 \/ var\(\s*--[\w-]+\s*\)\s*\)/gu;

/**
 * Each `@property` of `<number>` syntax that every stylesheet reads only as the alpha of a mask's
 * black (ADE motion, "Scroll edges"). One read anywhere else, a length or an opacity, is left out.
 */
export function maskStrengths(sheets) {
  const sources = sheets.map((sheet) => readSheet(sheet).source);
  const strengths = new Set();
  for (const source of sources)
    for (const [, name] of source.matchAll(
      /@property\s+(--[\w-]+)\s*\{[^}]*syntax\s*:\s*["']<number>["']/gu,
    ))
      strengths.add(name);
  for (const source of sources)
    for (const [, property, value] of source.matchAll(/(--[\w-]+|[a-z-]+)\s*:\s*([^;{}]+)/gu))
      for (const [, name] of (property === "mask-image"
        ? value.replaceAll(MASK_ALPHA, "")
        : value
      ).matchAll(/var\(\s*(--[\w-]+)/gu))
        strengths.delete(name);
  return strengths;
}
