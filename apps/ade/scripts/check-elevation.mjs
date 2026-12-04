// The stylesheet check for elevation (ADE design system, "Elevation and material"; the owner's
// choice A, 2026-12-04): a window over the app, a dialog, a sheet, the image viewer, or the floating
// reply card, takes `shadow.window`; a menu, popover, list, or floating button takes `shadow.menu`;
// and every floating glass surface takes one of them, so it reads as lifted in both modes.
import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";

/** The stylesheets of the surfaces that are windows over the app; every other one is a menu's kind. */
const WINDOWS = new Set([
  "src/ui/Sheet.module.css",
  "src/ui/ImageViewer.module.css",
  "src/ui/InputCard.module.css",
]);

const rules = (css) =>
  [...css.replace(/\/\*[\s\S]*?\*\//gu, "").matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)].map(
    ([, selector, body]) => ({ selector: selector.trim().replaceAll(/\s+/gu, " "), body }),
  );

/** The violations in one stylesheet. */
export function elevationViolations(css, file) {
  const window = WINDOWS.has(file);
  const violations = [];
  for (const { selector, body } of rules(css)) {
    if (window && /--shadow-menu\b/u.test(body))
      violations.push(`${file}: ${selector} is a window over the app but takes shadow.menu`);
    if (!window && /--shadow-window\b/u.test(body))
      violations.push(`${file}: ${selector} is a menu's kind of surface but takes shadow.window`);
    const glass =
      /background(?:-color)?\s*:\s*var\(--color-surface-floating\)/u.test(body) &&
      /backdrop-filter\s*:\s*(?!none)/u.test(body);
    if (glass && !/box-shadow\s*:[^;]*--shadow-(?:menu|window)\b/u.test(body))
      violations.push(`${file}: ${selector} floats on glass without its layer's shadow`);
  }
  return violations;
}

async function* stylesheets(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "generated") yield* stylesheets(path);
    } else if (entry.name.endsWith(".css")) yield path;
  }
}

/** Every violation in the interface's stylesheets. */
export async function checkElevation(root) {
  const violations = [];
  for await (const path of stylesheets(join(root, "src")))
    violations.push(...elevationViolations(await readFile(path, "utf8"), relative(root, path)));
  return violations;
}
