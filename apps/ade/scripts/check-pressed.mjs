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

/**
 * Pressable places that show a press another way, each with why: the image viewer's backdrop
 * closes the viewer on a press, so the press is shown by the viewer leaving.
 */
const SHOWN_OTHERWISE = new Set(["packages/ui/src/ImageViewer/ImageViewer.module.css .veil"]);

/** The cursors a control that acts on a press wears. */
const PRESSABLE_CURSOR = /(?:^|[;\s])cursor\s*:\s*(?:pointer|zoom-in|zoom-out)\b/u;

/** The tokens a press draws from. */
const PRESSED_TOKEN = /--opacity-tint-pressed|--filter-image-pressed/u;

/**
 * `text` split where `separator` matches a character outside brackets, parentheses, and quotes,
 * so `:not(:disabled, [aria-pressed="true"])` stays whole.
 */
export function splitOutside(text, separator) {
  const parts = [""];
  let depth = 0;
  let quote = null;
  for (const character of text) {
    if (quote !== null) {
      if (character === quote) quote = null;
    } else if (character === '"' || character === "'") quote = character;
    else if (character === "(" || character === "[") depth += 1;
    else if (character === ")" || character === "]") depth -= 1;
    else if (depth === 0 && separator.test(character)) {
      parts.push("");
      continue;
    }
    parts[parts.length - 1] += character;
  }
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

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

/** The violations of one stylesheet: each element that answers the pointer but shows no press. */
export function pressedViolations(css, stylesheet) {
  const rules = rulesOf(css);
  const violations = [];
  for (const name of pressableElements(css)) {
    if (SHOWN_OTHERWISE.has(`${stylesheet} ${name}`)) continue;
    const pressed = rules.some(
      ({ selector, body }) =>
        PRESSED_TOKEN.test(body) &&
        selectorsOf(selector).some(
          ([one, subject]) => elementOf(one) === name && /:active/u.test(subject),
        ),
    );
    if (!pressed)
      violations.push(
        `${stylesheet}: ${name} answers the pointer but shows no press from opacity.tint.pressed or filter.imagePressed`,
      );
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
