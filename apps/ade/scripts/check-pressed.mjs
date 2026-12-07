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

/**
 * Pressable places that show a press another way, each with why: the image viewer's backdrop
 * closes the viewer on a press, so the press is shown by the viewer leaving.
 */
const SHOWN_OTHERWISE = new Set(["packages/ui/src/ImageViewer/ImageViewer.module.css .veil"]);

/** The cursors a control that acts on a press wears. */
const PRESSABLE_CURSOR = /(?:^|[;\s])cursor\s*:\s*(?:pointer|zoom-in|zoom-out)\b/u;

/** The tokens a press draws from. */
const PRESSED_TOKEN = /--opacity-tint-pressed|--filter-image-pressed/u;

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
export function pressableElements(css) {
  const elements = new Set();
  for (const { selector, body } of rulesOf(css))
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

/** The paints a press can show through: the fill, and a filter, which lies over any fill. */
const PAINTS = { fill: /^background(?:-color)?$/u, filter: /^filter$/u };

/**
 * The paints a rule body sets, each mapped to whether its value reads a pressed token, directly or
 * through a custom property the same body sets from one, as FileChip's `--pressed-tint`.
 */
function paintsOf(body) {
  const declarations = splitOutside(body, /;/u).map((declaration) => {
    const colon = declaration.indexOf(":");
    return [declaration.slice(0, colon).trim(), declaration.slice(colon + 1)];
  });
  const carriers = declarations
    .filter(([property, value]) => property.startsWith("--") && PRESSED_TOKEN.test(value))
    .map(([property]) => new RegExp(`var\\(\\s*${property}\\s*[,)]`, "u"));
  const reads = (value) =>
    PRESSED_TOKEN.test(value) || carriers.some((carrier) => carrier.test(value));
  const paints = new Map();
  for (const [property, value] of declarations)
    for (const [paint, pattern] of Object.entries(PAINTS))
      if (pattern.test(property)) paints.set(paint, paints.get(paint) === true || reads(value));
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
 * The violations of one stylesheet: each element that answers the pointer but shows no press, and
 * each state under the pointer whose paint hides the press, as a variant's hover that outranks the
 * base `:active`. A state every press rules out with `:not()`, as a static row, is not pressable.
 */
export function pressedViolations(css, stylesheet) {
  const rules = rulesOf(css);
  const presses = paintingSelectors(rules, /:active/u).filter((press) =>
    [...press.paints.values()].includes(true),
  );
  const states = paintingSelectors(rules, /:hover|\[data-active\]/u);
  const violations = [];
  for (const name of pressableElements(css)) {
    if (SHOWN_OTHERWISE.has(`${stylesheet} ${name}`)) continue;
    const own = presses.filter((press) => press.element === name);
    if (own.length === 0) {
      violations.push(
        `${stylesheet}: ${name} answers the pointer but shows no press from opacity.tint.pressed or filter.imagePressed`,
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
  const violations = await missingFiles(root, filesOfClasses(SHOWN_OTHERWISE), "pressed");
  for await (const stylesheet of interfaceFiles(root, /\.module\.css$/u, [UI_SOURCE]))
    violations.push(
      ...pressedViolations(await readFile(stylesheet, "utf8"), relative(root, stylesheet)),
    );
  return violations.sort();
}
