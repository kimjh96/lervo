// The stylesheet check for elevation (ADE design system, "Elevation and material"; the owner's
// choice A, 2026-12-04): a window over the app, a dialog, a sheet, or the image viewer takes
// `shadow.window`; a menu, popover, list, or floating button takes `shadow.menu`; and every floating
// glass surface takes one of them, so it reads as lifted in both modes. No floating surface draws an
// edge: its shadow gives it its shape (owner, 2026-12-06). The floating reply card and the question
// card docked above it are floating cards: on `color.surface.floatingCard` with
// `shadow.floatingCard` and no drawn edge (owner, 2026-12-05). Every
// surface the window's body holds (`position: fixed`) also takes its layer from the stacking tokens:
// a window over the app stacks as a dialog, the launch view in front of all, and any other as an
// overlay, so the order never rests on which surface mounted last (ADE design system, "Layers").
import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";

/** The stylesheets of the surfaces that are windows over the app; every other one is a menu's kind. */
const WINDOWS = new Set(["src/ui/Sheet.module.css", "src/ui/ImageViewer.module.css"]);

/** The stylesheets of the floating cards, each of which puts its card on the floating-card surface. */
const FLOATING_CARDS = new Set([
  "src/ui/InputCard.module.css",
  "src/features/conversation/view/QuestionCard.module.css",
]);

const FLOATING_CARD = /background(?:-color)?\s*:\s*var\(--color-surface-floating-card\)/u;

/** A border that draws a line; `0` and `none` draw none, and a corner's radius is no line. */
const DRAWN_EDGE = /(?:^|;)\s*border(?!-radius)(?:-[a-z-]+)?\s*:\s*(?!0\b|none\b)\S/u;

/** The layer a surface over the window stacks on, by its stylesheet; every other one is an overlay. */
const LAYERS = new Map([
  ["src/ui/Sheet.module.css", "dialog"],
  ["src/ui/ImageViewer.module.css", "dialog"],
  ["src/app/launch.css", "launch"],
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
    // Floating glass, and any surface on a floating layer's shadow, takes its shape from that
    // shadow alone: a line around it read as a band apart from its body (ADE craft rules, 1; owner,
    // 2026-12-06).
    const floating = glass || /box-shadow\s*:[^;]*--shadow-(?:menu|window)\b/u.test(body);
    if (floating && DRAWN_EDGE.test(body))
      violations.push(`${file}: ${selector} floats with a drawn edge`);
    // A floating card, such as the question card docked above the reply card, takes its own
    // shadow and no drawn edge (ADE craft rules, 1).
    const card = FLOATING_CARD.test(body);
    if (card && !/box-shadow\s*:[^;]*--shadow-floating-card\b/u.test(body))
      violations.push(`${file}: ${selector} is a floating card without shadow.floatingCard`);
    if (card && DRAWN_EDGE.test(body))
      violations.push(`${file}: ${selector} is a floating card with a drawn edge`);
    const stack = /z-index\s*:\s*([^;]+)/u.exec(body)?.[1].trim();
    if (stack !== undefined && !/^var\(--stack-[a-z-]+\)$/u.test(stack))
      violations.push(`${file}: ${selector} stacks by ${stack}, not a stacking token`);
    if (/position\s*:\s*fixed/u.test(body)) {
      const layer = `var(--stack-${LAYERS.get(file) ?? "overlay"})`;
      if (stack !== layer)
        violations.push(`${file}: ${selector} floats over the window without z-index ${layer}`);
    }
  }
  // A floating card that went back to glass, or lost its surface, would pass every rule above.
  if (FLOATING_CARDS.has(file) && !rules(css).some(({ body }) => FLOATING_CARD.test(body)))
    violations.push(`${file}: holds a floating card that is not on color.surface.floatingCard`);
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
