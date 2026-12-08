// The component check for pressed controls (ADE design system, "States"): a control in the design
// system that answers the pointer also shows that it is held down, by a step of the primary text
// color over its fill under the pointer (`opacity.tint.pressed`) or, for an image, by darkening it
// (`filter.imagePressed`). Until 2026-12-07 no stylesheet in `packages/ui` had an `:active` rule,
// so every control looked the same held down as under the pointer.
import { readFile } from "node:fs/promises";
import { relative } from "node:path";

import { interfaceFiles, UI_SOURCE } from "./interface-sources.mjs";
import { rulesOf } from "./jsx-controls.mjs";
import { filesOfClasses, missingFiles } from "./named-files.mjs";
import { argumentsOf, outranks, simplesOf, specificity, splitOutside } from "./selectors.mjs";
import { readSheet } from "./stylesheet-read.mjs";

/**
 * Pressable places that show a press another way, each with why: an overlay's veil closes the
 * overlay on a press, so the press is shown by the overlay leaving; a text field takes the focus
 * as it is pressed, so the press is shown by its focus ring; an option list's "Other" mark is a
 * ring inside its line, so the press is shown by the line's fill, which `:active` steps as the
 * mark is held.
 */
const SHOWN_OTHERWISE = new Set([
  "packages/ui/src/OptionList/OptionList.module.css .otherChoice",
  "packages/ui/src/Overlay/Overlay.module.css .veil",
  "packages/ui/src/TextField/TextField.module.css .field",
]);

/**
 * The controls that are an image, each with why, and the only ones whose press may darken by
 * `filter.imagePressed`: a brightness step darkens in dark mode too, so on any other control it
 * would break "lighter in dark". An image button is an attached or sent image's thumbnail,
 * and a mark button is a project's or an agent's image or letter mark.
 */
const IMAGE_CONTROLS = new Set([
  "packages/ui/src/ImageButton/ImageButton.module.css .button",
  "packages/ui/src/MarkButton/MarkButton.module.css .button",
]);

/** The cursors a control that acts on a press wears. */
const PRESSABLE_CURSOR = /(?:^|[;\s])cursor\s*:\s*(?:pointer|zoom-in|zoom-out)\b/u;

/** The selectors of a selector list, each as `[selector, its last compound]`. */
const selectorsOf = (selectorList) =>
  splitOutside(selectorList, /,/u).map((selector) => [
    selector,
    splitOutside(selector, /[\s>+~]/u).at(-1) ?? "",
  ]);

/** A compound selector without its pseudo-classes and attributes, as `.chip` or `select`. */
const bare = (compound) =>
  compound.replaceAll(/\[[^\]]*\]|::?[\w-]+(?:\((?:[^()]|\([^()]*\))*\))?/gu, "");

/**
 * The element a selector styles, by name: its class, as `.button`, or, for an element without
 * one, the element under its ancestors, as `.chip select`; `undefined` for any other selector.
 */
export function elementOf(selector) {
  const compounds = splitOutside(selector, /[\s>+~]/u);
  const subject = compounds.at(-1) ?? "";
  const name = /^\.[\w-]+/u.exec(subject)?.[0];
  if (name !== undefined) return name;
  const tag = /^[a-z]+/u.exec(subject)?.[0];
  return tag === undefined ? undefined : [...compounds.slice(0, -1).map(bare), tag].join(" ");
}

/**
 * The elements in one stylesheet that answer the pointer themselves: a pressable cursor, a change
 * under the pointer, or a highlight that follows the pointer (`[data-active]`). An element whose
 * hover only reveals or styles something inside it, as `.tile:hover .remove`, is not one.
 */
function pressableElements(rules) {
  const elements = new Set();
  for (const { selector, body } of rules)
    for (const [one, subject] of selectorsOf(selector)) {
      const name = elementOf(one);
      if (name === undefined) continue;
      if (PRESSABLE_CURSOR.test(body) || /:hover|\[data-active\]/u.test(subject))
        elements.add(name);
    }
  return elements;
}

/**
 * What a selector asks of the page besides the pointer: its classes, tags, attributes, and other
 * states, without `:hover`, `:active`, the `[data-active]` highlight, or what `:not()` rules out.
 */
const conditionsOf = (selector) =>
  simplesOf(selector).filter(
    (simple) => !/^:(?:hover|active|not)\b/u.test(simple) && simple !== "[data-active]",
  );

/** What a selector rules out with `:not()`, as `[data-static]` in `.row:active:not([data-static])`. */
const ruledOutBy = (selector) =>
  simplesOf(selector)
    .filter((simple) => simple.startsWith(":not("))
    .flatMap((simple) => argumentsOf(simple).flatMap(simplesOf));

/**
 * The paints a press can show through, each with the one token it draws a press from: the fill,
 * and a filter, which lies over any fill.
 */
const PAINTS = {
  fill: { property: /^background(?:-color)?$/u, token: /--opacity-tint-pressed/u },
  filter: { property: /^filter$/u, token: /--filter-image-pressed/u },
};

/**
 * The paints a rule body sets, each mapped to whether its value reads that paint's pressed token,
 * directly or through a custom property the same body sets from it, as FileChip's `--pressed-tint`.
 */
function paintsOf(body) {
  const declarations = splitOutside(body, /;/u).map((declaration) => {
    const colon = declaration.indexOf(":");
    return [declaration.slice(0, colon).trim(), declaration.slice(colon + 1)];
  });
  const reads = (token, value) =>
    token.test(value) ||
    declarations.some(
      ([property, carried]) =>
        property.startsWith("--") &&
        token.test(carried) &&
        new RegExp(`var\\(\\s*${property}\\s*[,)]`, "u").test(value),
    );
  const paints = new Map();
  for (const [property, value] of declarations)
    for (const [paint, { property: pattern, token }] of Object.entries(PAINTS))
      if (pattern.test(property))
        paints.set(paint, paints.get(paint) === true || reads(token, value));
  return paints;
}

/**
 * The selectors of a stylesheet that paint the element named in `subjectState`'s compound, each
 * with its element, its specificity, its order, and its paints.
 */
const paintingSelectors = (rules, subjectState) =>
  rules.flatMap(({ selector, body }, order) => {
    const paints = paintsOf(body);
    if (paints.size === 0) return [];
    return selectorsOf(selector)
      .filter(([, subject]) => subjectState.test(subject))
      .map(([one]) => ({
        selector: one,
        element: elementOf(one),
        weight: specificity(one),
        order,
        paints,
      }));
  });

/**
 * Whether a press shows over a state under the pointer: the press holds whenever the state does,
 * and either it paints a pressed token on a paint the state leaves alone, or it outranks the state.
 */
function showsOver(press, state) {
  const conditions = new Set(conditionsOf(state.selector));
  if (!conditionsOf(press.selector).every((condition) => conditions.has(condition))) return false;
  const wins = (outranks(press.weight, state.weight) || press.order - state.order) > 0;
  return [...press.paints].some(
    ([paint, pressed]) => pressed && (wins || !state.paints.has(paint)),
  );
}

/**
 * A press kept to the paints its element may show it through, where a filter counts only on an
 * image control; `undefined` once no pressed paint is left.
 */
function pressFor(press, image) {
  const paints = new Map(
    [...press.paints].map(([paint, pressed]) => [paint, pressed && (image || paint !== "filter")]),
  );
  return [...paints.values()].includes(true) ? { ...press, paints } : undefined;
}

/**
 * The violations of one stylesheet: each element that answers the pointer but shows no press, and
 * each state under the pointer whose paint hides the press, as a variant's hover that outranks the
 * base `:active`. A state every press rules out with `:not()`, as a static row, is not pressable.
 * `images` names the image controls, as `"<stylesheet> <element>"`.
 */
export function pressedViolations(css, stylesheet, images = IMAGE_CONTROLS) {
  // The rules as CSS resolves them, so a nested `&:active` presses and a nested `&:hover` answers
  // the pointer; a stylesheet the check cannot read is named rather than passed.
  const { source, unread } = readSheet(css);
  if (unread.length > 0)
    return unread.map((reason) => `${stylesheet}: cannot read the stylesheet: ${reason}`);
  const rules = rulesOf(source);
  const presses = paintingSelectors(rules, /:active/u);
  const states = paintingSelectors(rules, /:hover|\[data-active\]/u);
  const violations = [];
  for (const name of pressableElements(rules)) {
    if (SHOWN_OTHERWISE.has(`${stylesheet} ${name}`)) continue;
    const image = images.has(`${stylesheet} ${name}`);
    const own = presses
      .filter((press) => press.element === name)
      .map((press) => pressFor(press, image))
      .filter((press) => press !== undefined);
    if (own.length === 0) {
      violations.push(
        `${stylesheet}: ${name} answers the pointer but shows no press from opacity.tint.pressed${image ? " or filter.imagePressed" : ", and only an image control darkens by filter.imagePressed"}`,
      );
      continue;
    }
    for (const state of states.filter((candidate) => candidate.element === name)) {
      const conditions = new Set(conditionsOf(state.selector));
      const open = own.filter(
        (press) => !ruledOutBy(press.selector).some((out) => conditions.has(out)),
      );
      if (open.length > 0 && !open.some((press) => showsOver(press, state)))
        violations.push(
          `${stylesheet}: ${state.selector} hides the press of ${name}; no :active that holds with it paints a pressed token over it`,
        );
    }
  }
  return violations;
}

/** Every violation in the design system's stylesheets. */
export async function checkPressed(root) {
  const violations = await missingFiles(
    root,
    filesOfClasses([...SHOWN_OTHERWISE, ...IMAGE_CONTROLS]),
    "pressed",
  );
  for await (const stylesheet of interfaceFiles(root, /\.module\.css$/u, [UI_SOURCE]))
    violations.push(
      ...pressedViolations(await readFile(stylesheet, "utf8"), relative(root, stylesheet)),
    );
  return violations.sort();
}
