// How the stylesheet checks read CSS text, so a check matches what CSS draws, whatever case or
// vendor prefix the source writes it in.

/**
 * A stylesheet as every check reads it: without comments, and with the names CSS reads in any case
 * written in one. At-rule, property, and function names are lowercase and lose a vendor prefix, so
 * `@-webkit-keyframes`, `OPACITY`, and `BLUR(` are what they draw; custom properties, classes, and
 * keyframe names keep their case, which CSS reads. Each check once matched only the lowercase form
 * and let `@KEYFRAMES` or `ANIMATION:` close a glass by its opacity (Orin, 2026-12-07).
 */
export function canonical(css) {
  const vendor = String.raw`(?:-(?:webkit|moz|ms|o)-)?`;
  return css
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replaceAll(
      new RegExp(`@${vendor}([a-z][\\w-]*)`, "giu"),
      (_, name) => `@${name.toLowerCase()}`,
    )
    .replaceAll(
      new RegExp(`([{;]\\s*)${vendor}([a-z][\\w-]*)(?=\\s*:)`, "giu"),
      (_, before, name) => `${before}${name.toLowerCase()}`,
    )
    .replaceAll(/(?<![\w-])([a-z][\w-]*)\(/giu, (_, name) => `${name.toLowerCase()}(`);
}
