// The stylesheet check for elevation (ADE design system, "Elevation and material"; the owner's
// choice A, 2026-12-04). Every floating surface wears the one shared glass (`shared-glass.mjs`), which
// gives a window over the app `shadow.window`, a menu, popover, list, or floating button
// `shadow.menu`, and a floating card `shadow.floatingCard`; no other stylesheet makes the glass or
// takes one of those shadows, but the image viewer's, whose picture is a window without glass. No
// floating surface draws an edge: its shadow gives it its shape (owner, 2026-12-06). None scrolls
// itself: its glass reaches past its edge, so a scroller would hold that layer as content. A state that
// tints the glass tints the cap over it the same, or the cap would hide it.
// Every surface the window's body holds (`position: fixed`) also takes its layer from the stacking
// tokens: a window over the app stacks as a dialog, the launch view in front of all, and any other as
// an overlay, so the order never rests on which surface mounted last (ADE design system, "Layers").
import { readFile } from "node:fs/promises";
import { relative } from "node:path";

import { declarations, declares, valuesOf } from "./declarations.mjs";
import { interfaceFiles } from "./interface-sources.mjs";
import { interfaceModules, rulesOf } from "./jsx-controls.mjs";
import { missingFiles } from "./named-files.mjs";
import {
  glassCopyViolations,
  glassWearers,
  halfTintViolations,
  scrollsItsGlass,
  SHARED_GLASS,
  sharedGlassViolations,
} from "./shared-glass.mjs";
import { subjects } from "./styled-elements.mjs";

/** The stylesheet of the one window over the app that is no glass: the image viewer's picture. */
const PICTURE = "packages/ui/src/ShownImage/ShownImage.module.css";

/**
 * The wearers that are glass in one of their states only, by the attribute that says so: the input
 * card floats over a conversation and lies on the window at the start.
 */
const GLASS_WHILE = new Map([
  ["packages/ui/src/InputCard/InputCard.module.css", new Map([["data-surface", "floating"]])],
]);

/** A border property; a corner's radius is no line. */
const BORDER = /^border(?!-radius)(?:-[a-z-]+)?$/u;

/** A value that draws a line: `0` and `none` draw none. */
const DRAWS = /^(?!0\b|none\b)\S/u;

/** A menu's or a window's shadow, which lifts a surface onto a floating layer. */
const FLOATING_SHADOW = /--shadow-(?:menu|window|floating-card)\b/u;

/** A floating layer's own shadow, which alone gives a floating surface its shape. */
const LAYER_SHADOW = /^var\(--shadow-(?:menu|window|floating-card)\)$/u;

/**
 * The surface's own focus, whose ring marks the focus, not the surface's edge: its `:focus` or
 * `:focus-visible`. `:focus-within` is not one: a menu holds the focus of its items as long as it is
 * open, so its ring would stay.
 */
const FOCUS = /:focus(?:-visible)?(?![\w-])/u;

/**
 * The input card's own focus: `data-keyboard-focus`, which it sets while its field holds a focus
 * that came from the keyboard, since the card draws its field's ring (`InputCard` in `@lervo/ui`). It
 * marks a focus only in the input card's stylesheet.
 */
const KEYBOARD_FOCUS = {
  file: "packages/ui/src/InputCard/InputCard.module.css",
  pattern: /\[data-keyboard-focus\]/u,
};

/** An outline property; its offset alone draws nothing. */
const OUTLINE = /^outline(?:-(?:style|width|color))?$/u;

/** The layer a surface over the window stacks on, by its stylesheet; every other one is an overlay. */
const LAYERS = new Map([
  ["packages/ui/src/overlay-motion/overlay-motion.module.css", "dialog"],
  ["apps/ade/src/app/launch.css", "launch"],
]);

/**
 * Whether a rule's element can be a floating one: it is the glass marker, or it shares a class with
 * it and asks for no attribute value the floating one rules out. `.card` and `.card[data-open]`
 * style `.card[data-surface="floating"]`; `.card[data-surface="input"]` does not.
 */
const styles = (element, surface) =>
  (surface.glassMarker
    ? element.attributes.has("data-glass")
    : element.classes.some((name) => surface.classes.includes(name))) &&
  [...element.attributes].every(
    ([name, value]) =>
      value === null ||
      !surface.attributes.has(name) ||
      [null, value].includes(surface.attributes.get(name)),
  );

/** Whether a rule declares a property that `property` matches with a value that draws a line. */
const drawsBy = (body, property) =>
  declarations(body).some(([name, value]) => property.test(name) && DRAWS.test(value));

/**
 * A line drawn around a floating surface, in any rule that styles it: a border that draws, an
 * outline, or a box-shadow beyond its layer's own, such as an inset 1 px ring. The surface's own
 * focus ring, an outline or a ring under its own `:focus` or `:focus-visible`, or the input card's
 * `data-keyboard-focus`, is the focus, not an edge; a border never is.
 */
function drawsEdge(element, body, file) {
  if (drawsBy(body, BORDER)) return true;
  // Read on the compound with what `:has()` or `:is()` hold left out, so a descendant's focus
  // (`.menu:has(:focus)`) is not the surface's own.
  if (FOCUS.test(element.last)) return false;
  if (file === KEYBOARD_FOCUS.file && KEYBOARD_FOCUS.pattern.test(element.last)) return false;
  return (
    drawsBy(body, OUTLINE) ||
    valuesOf(body, "box-shadow").some((value) => value !== "none" && !LAYER_SHADOW.test(value))
  );
}

/** The violations of a rule that takes a floating layer's shadow outside the shared glass. */
function shadowViolations({ selector, body }, file) {
  const shadows = valuesOf(body, "box-shadow").filter((value) => FLOATING_SHADOW.test(value));
  if (shadows.length === 0) return [];
  if (file !== PICTURE)
    return [`${file}: ${selector} takes a floating layer's shadow itself; wear the shared glass`];
  return shadows.some((value) => !/--shadow-window\b/u.test(value))
    ? [`${file}: ${selector} is a window over the app but does not take shadow.window`]
    : [];
}

/** The violations of a rule's place in the stack. */
function stackViolations({ selector, body }, file) {
  const violations = [];
  // The last declaration of a property is the one that holds.
  const stack = valuesOf(body, "z-index").at(-1);
  if (stack !== undefined && !/^var\(--stack-[a-z-]+\)$/u.test(stack))
    violations.push(`${file}: ${selector} stacks by ${stack}, not a stacking token`);
  if (declares(body, "position", /^fixed$/u)) {
    const layer = `var(--stack-${LAYERS.get(file) ?? "overlay"})`;
    if (stack !== layer)
      violations.push(`${file}: ${selector} floats over the window without z-index ${layer}`);
  }
  return violations;
}

/**
 * The violations in one stylesheet. `worn` names the classes it gives an element that wears the
 * shared glass, which its component says (`glassWearers`).
 */
export function elevationViolations(css, file, worn = new Set()) {
  const sheet = rulesOf(css);
  const shared = file === SHARED_GLASS;
  const violations = shared
    ? sharedGlassViolations(css)
    : [...glassCopyViolations(css, file), ...halfTintViolations(css, file)];
  const attributes = GLASS_WHILE.get(file) ?? new Map();
  const wearers = [{ classes: [...worn], attributes }];
  // Any rule on a floating element can draw its edge, so the edge is checked on every one of them.
  const floating = [{ glassMarker: true, classes: [], attributes: new Map() }, ...wearers];
  for (const { selector, body } of sheet)
    if (declares(body, "box-shadow", FLOATING_SHADOW))
      floating.push(...subjects(selector).filter(({ classes }) => classes.length > 0));
  for (const rule of sheet) {
    if (!shared) violations.push(...shadowViolations(rule, file));
    for (const element of subjects(rule.selector)) {
      if (
        drawsEdge(element, rule.body, file) &&
        floating.some((surface) => styles(element, surface))
      )
        violations.push(`${file}: ${element.part} floats with a drawn edge`);
      if (scrollsItsGlass(rule.body) && wearers.some((surface) => styles(element, surface)))
        violations.push(`${file}: ${element.part} scrolls its glass; scroll a part inside it`);
    }
    violations.push(...stackViolations(rule, file));
  }
  return violations;
}

/** Every violation in the interface's stylesheets. */
export async function checkElevation(root) {
  // A named stylesheet that is gone would let its surface pass unseen, as when the design system
  // moves (ADR-0742), so each one the check names must be found.
  const named = [
    SHARED_GLASS,
    PICTURE,
    ...GLASS_WHILE.keys(),
    ...LAYERS.keys(),
    KEYBOARD_FOCUS.file,
  ];
  const violations = await missingFiles(root, named, "elevation");
  const { sources, sourceOf } = await interfaceModules(root);
  const wearers = glassWearers(root, sources, sourceOf);
  // With no wearer read, no wearer's stylesheet is checked, so that is a failure and not a pass.
  if (wearers.size === 0 && violations.length === 0)
    violations.push(`${SHARED_GLASS}: no component wears it that the elevation check can read`);
  for await (const path of interfaceFiles(root, /\.css$/u))
    violations.push(
      ...elevationViolations(await readFile(path, "utf8"), relative(root, path), wearers.get(path)),
    );
  return violations;
}
