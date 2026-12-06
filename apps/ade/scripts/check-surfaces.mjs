// The surface check (ADE craft rules, 1 and 2): every surface that floats over the window comes
// from the shared components in `src/ui`, and no surface on the window glass is a drawn box.
//
// A floating surface built in a feature's own stylesheet drifted from the rule as each was built:
// two working-line lists went opaque, and three popovers each carried their own placement and
// dismissal (surface audit, pli_e4f080ee). So only the shared components may hold a floating
// material, stand fixed over the window, or lift an element into the body; a feature composes them.
// A line drawn all around a surface reads as a box, where the window's surfaces part by fill and
// light (owner, 2026-12-06), so no surface draws one: not by a border on four sides, however its
// sides and longhands are written, not by an outline, and not by a shadow with no offset or blur
// that only spreads into a ring. Two lines are no box: the faint inset edge in `border.subtle`,
// which is the window's light on a surface's rim, and a line in a mark's color (the accent, a
// status, a diff, a mark, a link), which shows focus, a choice, a drop, or a state.
import { access, readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";

/** The shared components' directory: the only one that may build a floating surface. */
export const SHARED = "src/ui/";

/**
 * The stylesheets outside the shared components that stand fixed over the window by design, each
 * with why: the launch view covers the window before the app mounts (ADE design system, "Layers").
 */
const FIXED = new Set(["src/app/launch.css"]);

/** A floating surface's material: its fill, its blur, or a floating layer's shadow. */
const FLOATING_MATERIAL =
  /--color-surface-floating(?:-card)?\b|backdrop-filter\s*:\s*(?!none)|--shadow-(?:menu|window|floating-card)\b/u;

/**
 * The rings drawn on purpose, each with why: a radio option's ring is the glyph of a choice not yet
 * made, the size of an icon, and parts nothing from the window.
 */
const GLYPHS = new Set(["src/features/conversation/view/QuestionCard.module.css .mark"]);

/** A mark's colors: a line in one shows focus, a choice, a drop, or a state, not a box. */
const MARK = /--color-(?:accent|status-|diff-|mark-|text-link|text-highlight)/u;

/** The window's light on a surface's rim: the one neutral edge a surface may keep. */
const EDGE = "var(--color-border-subtle)";

const STYLES = new Set([
  "none",
  "hidden",
  "solid",
  "dashed",
  "dotted",
  "double",
  "groove",
  "ridge",
  "inset",
  "outset",
]);

const SIDES = ["top", "right", "bottom", "left"];

/** The physical sides each border property names, for a window written left to right. */
const SIDES_OF = {
  "": SIDES,
  top: ["top"],
  right: ["right"],
  bottom: ["bottom"],
  left: ["left"],
  block: ["top", "bottom"],
  inline: ["left", "right"],
  "block-start": ["top"],
  "block-end": ["bottom"],
  "inline-start": ["left"],
  "inline-end": ["right"],
};

/**
 * A value's pieces between separators outside function calls, at any depth, so a call such as
 * `color-mix(…, calc(var(…) * 100%), …)` stays one piece however deeply it nests.
 */
const split = (value, separator) => {
  const found = [];
  let depth = 0;
  let start = 0;
  for (const [index, letter] of [...value].entries()) {
    if (letter === "(") depth += 1;
    else if (letter === ")") depth -= 1;
    else if (depth === 0 && separator.test(letter)) {
      found.push(value.slice(start, index));
      start = index + 1;
    }
  }
  return [...found, value.slice(start)].map((piece) => piece.trim()).filter(Boolean);
};

/** A value's words, keeping each function call whole. */
const words = (value) => split(value, /\s/u);

/** A value's top-level parts, split on commas outside function calls. */
const parts = (value) => split(value, /,/u);

/** Whether a word names a color: a color function or value, or a color token. */
const isColor = (word) =>
  /--color-|^(?:#|rgba?\(|hsla?\(|color-mix\(|light-dark\()|^(?:currentcolor|transparent)$/iu.test(
    word,
  );

/**
 * Whether a word is plainly a length: a number, a width keyword, arithmetic on lengths, or a custom
 * property of a length family in the token set. A custom property of no known family may be either,
 * so a line and a shadow read it by its place.
 */
const isLength = (word) =>
  /^[-+.\d]|^(?:thin|medium|thick)$|^(?:calc|min|max|clamp)\(|^var\(--(?:space|size|border-width|focus-ring|radius)-/u.test(
    word,
  );

const isZero = (word) => /^0(?:\.0*)?(?:[a-z]+)?$/u.test(word);

/** Whether a line in `color` reads as a drawn line: a neutral color, not a mark's or none. */
const drawn = (color) => color !== "transparent" && !MARK.test(color);

/** A line's style, width, and color, as far as one shorthand value names them. */
const line = (value) => {
  const found = {};
  const unknown = [];
  for (const word of words(value)) {
    if (STYLES.has(word)) found.style = word;
    else if (isColor(word)) found.color = word;
    else if (isLength(word)) found.width = word;
    else unknown.push(word);
  }
  // A word of no known kind is the color the line lacks, or else its width: either way the line
  // counts as drawn unless a mark's color is named.
  for (const word of unknown)
    if (found.color === undefined) found.color = word;
    else found.width = word;
  return found;
};

/** A longhand's values for the sides it names: one, two, three, or four, as CSS spreads them. */
const spread = (values, sides) => {
  if (sides.length !== 4) return sides.map((side) => [side, values[0]]);
  const [top, right = top, bottom = top, left = right] = values;
  return [
    ["top", top],
    ["right", right],
    ["bottom", bottom],
    ["left", left],
  ];
};

const declarations = (body) =>
  body
    .split(";")
    // A declaration marked `!important` draws the same line, so the mark is read off its value.
    .map((declaration) =>
      /^\s*([a-z-]+)\s*:\s*([\s\S]*?)\s*(?:!\s*important\s*)?$/iu.exec(declaration),
    )
    .filter((match) => match !== null)
    .map(([, property, value]) => [property, value]);

/** Whether a rule's border draws a line on all four sides, however its properties are written. */
const drawsBox = (body) => {
  const set = Object.fromEntries(SIDES.map((side) => [side, {}]));
  for (const [property, value] of declarations(body)) {
    const match =
      /^border(?:-(top|right|bottom|left|block|inline)(?:-(start|end))?)?(?:-(style|width|color))?$/u.exec(
        property,
      );
    if (match === null) continue;
    const [, axis, end, part] = match;
    const sides = SIDES_OF[[axis, end].filter(Boolean).join("-")];
    if (part === undefined)
      // A shorthand sets all three on its sides, its unnamed parts back to none.
      for (const side of sides) set[side] = line(value);
    else for (const [side, one] of spread(words(value), sides)) set[side][part] = one;
  }
  return SIDES.every((side) => {
    const { style, width, color } = set[side];
    if (style === undefined && color === undefined) return false;
    if (style === "none" || style === "hidden") return false;
    if (width !== undefined && isZero(width)) return false;
    return drawn(color ?? "currentcolor");
  });
};

/** Whether a rule draws an outline in a neutral color; the focus ring's is the accent's. */
const drawsOutline = (body) => {
  let found = {};
  for (const [property, value] of declarations(body))
    if (property === "outline") found = line(value);
    else if (/^outline-(?:style|width|color)$/u.test(property))
      found = { ...found, [property.slice("outline-".length)]: value.trim() };
  const { style, width, color } = found;
  if (style === undefined || style === "none" || style === "hidden") return false;
  if (width !== undefined && isZero(width)) return false;
  return drawn(color ?? "currentcolor");
};

/**
 * How a shadow's words may divide into its lengths and its color. The color stands first or last,
 * so four words are four lengths in the current color, and of five the color is an end that is not
 * plainly a length; when neither end is known, both readings stand, and a ring in either counts.
 */
const readings = (all) =>
  (all.length === 4
    ? [{ color: "currentcolor", lengths: all }]
    : all.length === 5
      ? [
          { color: all[0], lengths: all.slice(1) },
          { color: all[4], lengths: all.slice(0, 4) },
        ]
      : []
  ).filter(({ color, lengths }) => !isLength(color) && !lengths.some(isColor));

/**
 * The rings a rule's shadow draws: a shadow with no offset and no blur that only spreads, in a
 * neutral color, other than the faint inset edge.
 */
const rings = (body) =>
  declarations(body)
    .filter(([property]) => property === "box-shadow")
    .flatMap(([, value]) => parts(value))
    .filter((shadow) => {
      const all = words(shadow);
      const inset = all.includes("inset");
      return readings(all.filter((word) => word !== "inset")).some(({ color, lengths }) => {
        const [x, y, blur, spreadBy] = lengths;
        if (!isZero(x) || !isZero(y) || !isZero(blur) || isZero(spreadBy)) return false;
        if (inset && color === EDGE) return false;
        return drawn(color);
      });
    });

const rules = (css) =>
  [...css.replace(/\/\*[\s\S]*?\*\//gu, "").matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)].map(
    ([, selector, body]) => ({ selector: selector.trim().replaceAll(/\s+/gu, " "), body }),
  );

const shared = (file) => file.startsWith(SHARED);

/** The violations in one stylesheet. */
export function stylesheetViolations(css, file) {
  const violations = [];
  for (const { selector, body } of rules(css)) {
    if (!shared(file) && FLOATING_MATERIAL.test(body))
      violations.push(
        `${file}: ${selector} builds a floating surface outside ${SHARED}; compose a shared component`,
      );
    if (!shared(file) && !FIXED.has(file) && /position\s*:\s*fixed/u.test(body))
      violations.push(
        `${file}: ${selector} stands over the window outside ${SHARED}; compose a shared component`,
      );
    const named = `${file} ${selector}`;
    if (drawsBox(body))
      violations.push(
        `${file}: ${selector} draws a box; part it from the window by fill and light (ADE craft rules, 2)`,
      );
    if (drawsOutline(body))
      violations.push(
        `${file}: ${selector} draws an outline; part it from the window by fill and light (ADE craft rules, 2)`,
      );
    if (!GLYPHS.has(named) && rings(body).length > 0)
      violations.push(
        `${file}: ${selector} draws a ring; part it from the window by fill and light (ADE craft rules, 2)`,
      );
  }
  return violations;
}

/** The violations in one script: a portal into the body is a floating surface's own. */
export function scriptViolations(source, file) {
  return !shared(file) && /\bcreatePortal\s*\(/u.test(source)
    ? [`${file}: lifts an element into the body outside ${SHARED}; compose a shared component`]
    : [];
}

async function* files(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "generated") yield* files(path);
    } else yield path;
  }
}

const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );

/** Every violation in the interface's sources. */
export async function checkSurfaces(root) {
  const violations = [];
  // A path that names nothing would let every file pass, as when the design system moves.
  const glyphs = [...GLYPHS].map((glyph) => glyph.split(" ")[0]);
  for (const named of [SHARED, ...FIXED, ...glyphs])
    if (!(await exists(join(root, named))))
      violations.push(`${named}: named by the surface check but missing; move the check with it`);
  for await (const path of files(join(root, "src"))) {
    const file = relative(root, path);
    if (file.endsWith(".css"))
      violations.push(...stylesheetViolations(await readFile(path, "utf8"), file));
    else if (/\.tsx?$/u.test(file) && !/\.test\.tsx?$/u.test(file))
      violations.push(...scriptViolations(await readFile(path, "utf8"), file));
  }
  return violations;
}
