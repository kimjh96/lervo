// The component check for disabled controls (ADE craft rules, 6 and 19): a control that a view
// disables dims to `opacity.disabled` and no longer changes under the pointer, so it never looks
// as if it could act. On 2026-12-04 a sheet's "Remove Role" and "Edit Role", the project sheet's
// location, and a question's options stayed at full strength while disabled and still lit up on
// hover.
import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";

import { controls, rulesOf, stylesheetsOf } from "./jsx-controls.mjs";
import { filesOfClasses, missingFiles } from "./named-files.mjs";

/**
 * Disabled controls that show it another way, each with why: a moved or deleted file's chip shows
 * as a missing file, a preparing image shows its sweep, a room link that cannot open reads as
 * plain text, and a segment is disabled only for the moment a switch takes, where dimming would
 * flash.
 */
const SHOWN_OTHERWISE = new Set([
  "src/ui/FileChip.module.css .open",
  "src/ui/AttachmentTray.module.css .open",
  "src/features/conversation/view/renderers.module.css .roomLink",
  "src/ui/SegmentedControl.module.css .segment",
]);

const escape = (name) => name.replaceAll("-", "\\-");

/** The violations of one class that a control with a `disabled` prop wears. */
export function disabledViolations(css, stylesheet, className) {
  if (SHOWN_OTHERWISE.has(`${stylesheet} .${className}`)) return [];
  const own = new RegExp(`\\.${escape(className)}(?![\\w-])`, "u");
  const violations = [];
  const rules = rulesOf(css).filter(({ selector }) => own.test(selector));
  const dims = rules.some(
    ({ selector, body }) =>
      /:disabled/u.test(selector) &&
      /(?:^|[;\s])opacity\s*:\s*(?:var\(--opacity-disabled\)|0\b)/u.test(body),
  );
  if (!dims) violations.push(`${stylesheet}: .${className} does not dim when disabled`);
  for (const { selector } of rules)
    for (const part of selector.split(","))
      if (own.test(part) && /:hover/u.test(part) && !/:not\(:disabled\)|:enabled/u.test(part))
        violations.push(`${stylesheet}: ${part.trim()} changes under the pointer while disabled`);
  return violations;
}

async function* files(directory, extension) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "generated") yield* files(path, extension);
    } else if (extension.test(entry.name)) yield path;
  }
}

/** Every violation in the interface's components. */
export async function checkControls(root) {
  const sources = new Map();
  for await (const path of files(join(root, "src"), /\.tsx$/u))
    sources.set(path, await readFile(path, "utf8"));
  const sourceOf = (module) => sources.get(`${module}.tsx`) ?? sources.get(`${module}.ts`);
  const checked = new Map();
  for (const [path, source] of sources) {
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
  return violations.sort();
}
