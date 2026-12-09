// The component check for disabled controls (ADE craft rules, 6 and 19): a control that a view
// disables dims to `opacity.disabled` and no longer changes under the pointer, so it never looks
// as if it could act. On 2026-12-04 a sheet's "Remove Role" and "Edit Role", the project sheet's
// location, and a question's options stayed at full strength while disabled and still lit up on
// hover.
//
// It also keeps a held control in its hover look (ADE design system, "States"): no stylesheet
// styles `:active`. Until pli_f72d03f2 a held control mixed a step of its own into its fill, which
// the color transition faded in, so a press read as a flicker (Mira).
import { readFile } from "node:fs/promises";
import { relative } from "node:path";

import { interfaceFiles } from "./interface-sources.mjs";
import { controls, interfaceModules, rulesOf, stylesheetsOf } from "./jsx-controls.mjs";
import { filesOfClasses, missingFiles } from "./named-files.mjs";
import { argumentsOf, simplesOf, splitOutside } from "./selectors.mjs";
import { readSheet } from "./stylesheet-read.mjs";

/**
 * Whether a selector holds off a disabled control, as `:enabled` or a `:not()` that names
 * `:disabled`, alone or among others such as `:not(:disabled, [aria-checked="true"])`.
 */
const holdsOffDisabled = (selector) =>
  simplesOf(selector).some(
    (simple) =>
      simple === ":enabled" ||
      (simple.startsWith(":not(") && argumentsOf(simple).includes(":disabled")),
  );

/**
 * Disabled controls that show it another way, each with why: a moved or deleted file's chip shows
 * as a missing file, words that act, such as a room link, read as the sentence around them while
 * they cannot open, and a segment is disabled only for the moment a switch takes, where dimming
 * would flash.
 */
const SHOWN_OTHERWISE = new Set([
  "packages/ui/src/FileChip/FileChip.module.css .open",
  "packages/ui/src/TextButton/TextButton.module.css .text",
  "packages/ui/src/SegmentedControl/SegmentedControl.module.css .segment",
]);

const escape = (name) => name.replaceAll("-", "\\-");

/**
 * The violations of one class that a control with a `disabled` prop wears, read from its rules as
 * CSS resolves them, so a nested `&:disabled` dims it and a nested `&:hover` lights it. A
 * stylesheet the check cannot read is named rather than passed.
 */
export function disabledViolations(css, stylesheet, className) {
  if (SHOWN_OTHERWISE.has(`${stylesheet} .${className}`)) return [];
  const { source, unread } = readSheet(css);
  if (unread.length > 0)
    return unread.map((reason) => `${stylesheet}: cannot read the stylesheet: ${reason}`);
  const own = new RegExp(`\\.${escape(className)}(?![\\w-])`, "u");
  const violations = [];
  const rules = rulesOf(source).filter(({ selector }) => own.test(selector));
  const dims = rules.some(
    ({ selector, body }) =>
      /:disabled/u.test(selector) &&
      /(?:^|[;\s])opacity\s*:\s*(?:var\(--opacity-disabled\)|0\b)/u.test(body),
  );
  if (!dims) violations.push(`${stylesheet}: .${className} does not dim when disabled`);
  for (const { selector } of rules)
    for (const part of splitOutside(selector, /,/u))
      if (own.test(part) && /:hover/u.test(part) && !holdsOffDisabled(part))
        violations.push(`${stylesheet}: ${part} changes under the pointer while disabled`);
  return violations;
}

/**
 * The rules of one stylesheet that style a control while it is held down, read as CSS resolves
 * them, so a nested `&:active` counts. A stylesheet the check cannot read is named rather than
 * passed.
 */
export function heldViolations(css, stylesheet) {
  const { source, unread } = readSheet(css);
  if (unread.length > 0)
    return unread.map((reason) => `${stylesheet}: cannot read the stylesheet: ${reason}`);
  return rulesOf(source)
    .filter(({ selector }) => /:active\b/u.test(selector))
    .map(
      ({ selector }) => `${stylesheet}: ${selector} styles a held control, which keeps its hover`,
    );
}

/** Every violation in the interface's components. */
export async function checkControls(root) {
  const { sources, sourceOf } = await interfaceModules(root);
  const checked = new Map();
  for (const [path, source] of sources) {
    if (!path.endsWith(".tsx")) continue;
    const stylesheets = stylesheetsOf(source, path, sourceOf);
    // Buttons and selects; a field a form disables while it submits keeps its look (craft rule 6
    // names buttons), and this check does not judge it.
    for (const [tag, attributes] of controls(source)) {
      if (tag !== "button" && tag !== "select") continue;
      if (!/(?:^|\s)disabled(?:=|\s|$)/u.test(attributes)) continue;
      const styled = /className=\{(\w+)\.(\w+)\}/u.exec(attributes);
      if (styled === null || !stylesheets.has(styled[1])) continue;
      checked.set(`${stylesheets.get(styled[1])}\n${styled[2]}`, [
        stylesheets.get(styled[1]),
        styled[2],
      ]);
    }
  }
  const violations = await missingFiles(root, filesOfClasses(SHOWN_OTHERWISE), "control");
  for (const [stylesheet, className] of checked.values())
    violations.push(
      ...disabledViolations(
        await readFile(stylesheet, "utf8"),
        relative(root, stylesheet),
        className,
      ),
    );
  for await (const stylesheet of interfaceFiles(root, /\.css$/u))
    violations.push(
      ...heldViolations(await readFile(stylesheet, "utf8"), relative(root, stylesheet)),
    );
  return violations.sort();
}
