// The component check for keyboard focus (ADE design system, "Accessibility"; ADE craft rules,
// 19): every control a key can reach draws a focus ring, and every region that scrolls can take
// the focus, so the arrow keys scroll it. WebKit never focuses a scrolling region by itself.
import { readFile } from "node:fs/promises";
import { relative } from "node:path";

import { declares } from "./declarations.mjs";
import { interfaceFiles } from "./interface-sources.mjs";
import { controls, interfaceModules, stylesheetsOf } from "./jsx-controls.mjs";
import { filesOfClasses, missingFiles } from "./named-files.mjs";

/**
 * Scrolling regions that need no focus of their own, each with why: every row in the workspace
 * list is a control, so moving the focus through the rows scrolls it; a menu keeps the focus and
 * its keys scroll the row they choose into view.
 */
const SCROLLS_THROUGH_ITS_CONTROLS = new Set([
  "apps/ade/src/features/workspaces/view/WorkspaceList/WorkspaceList.module.css .list",
  "packages/ui/src/PopoverMenu/PopoverMenu.module.css .rows",
]);

/**
 * The stylesheets of input cards, which draw the ring for their field only while the focus came
 * from the keyboard (`data-keyboard-focus`), since a text field matches `:focus-visible` on every
 * press of the pointer too (ADE patterns, "Focus is always visible"; owner, 2026-12-05).
 */
const INPUT_CARDS = new Set(["packages/ui/src/InputCard/InputCard.module.css"]);

/** The field an input card draws the ring for (`keyboardRingViolations`), so it draws none itself. */
const CARD_FIELDS = new Set(["packages/ui/src/InputField/InputField.module.css .field"]);

const SCROLLS = /(?:^|[;{\s])overflow(?:-[xy])?\s*:\s*(?:auto|scroll)\b/u;

const withoutComments = (css) => css.replace(/\/\*[\s\S]*?\*\//gu, "");

/**
 * Whether `css` draws a ring when the element of `className` has the focus: an outline that is not
 * `none`, or an inset shadow of the focus ring's width.
 */
function drawsRing(css, className) {
  const name = className.replaceAll("-", "\\-");
  const focused = new RegExp(
    `\\.${name}(?![\\w-])[^{},]*:focus(?:-visible|-within)?\\b|:has\\([^)]*\\.${name}(?![\\w-])[^)]*:focus`,
    "u",
  );
  return [...css.matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)].some(
    ([, selector, body]) =>
      focused.test(selector) &&
      (declares(body, "outline", /^(?!0|none\b)/u) ||
        declares(body, "box-shadow", /--focus-ring-width/u)),
  );
}

/**
 * The violations in one component: a control that a key reaches, styled by a stylesheet class
 * without a ring for its focus. A control kept out of the focus order (`tabIndex={-1}`), such as a
 * menu's item under the menu's own focus, needs none.
 */
export function ringViolations(source, file, readStylesheet, sourceOf, root = "") {
  const violations = [];
  const stylesheets = stylesheetsOf(source, file, sourceOf);
  for (const [tag, attributes] of controls(source)) {
    if (/tabIndex=\{-1\}/u.test(attributes)) continue;
    const styled = /className=\{(\w+)\.(\w+)\}/u.exec(attributes);
    if (styled === null || !stylesheets.has(styled[1])) continue;
    const stylesheet = stylesheets.get(styled[1]);
    if (CARD_FIELDS.has(`${relative(root, stylesheet)} .${styled[2]}`)) continue;
    const css = withoutComments(readStylesheet(stylesheet));
    if (!drawsRing(css, styled[2]))
      violations.push(`${file}: <${tag}> styled .${styled[2]} draws no focus ring`);
  }
  return violations;
}

/**
 * The violations in one component's overlay drawn in a portal: a dialog or a menu gives the focus
 * back to the control that opened it when it closes (`useFocusReturn`), a dialog takes the focus as
 * it opens, and a menu names its chosen item.
 */
export function overlayViolations(source, file) {
  if (!source.includes("createPortal(")) return [];
  const violations = [];
  const dialog = /role="dialog"/u.test(source);
  const menu = /role="menu"/u.test(source);
  if ((dialog || menu) && !source.includes("useFocusReturn("))
    violations.push(`${file}: an overlay that takes the focus never gives it back`);
  // A dialog takes the focus as it opens, without waiting for its motion (ADE motion, "Overlays").
  if (dialog && !/\.focus\(/u.test(source))
    violations.push(`${file}: a dialog never takes the focus as it opens`);
  // A menu or a list of suggestions stays in the window: it places itself by the menu rule, which
  // caps its height at the window's edge so its rows scroll (the approved menu mockup, 2026-12-04;
  // a 17-role hire menu ran past the window's bottom before it). The rule lives in `@lervo/ui`'s
  // `placement/`, where only a shared component, the one kind that may portal, reaches it.
  if ((menu || /role="listbox"/u.test(source)) && !source.includes('from "../placement"'))
    violations.push(
      `${file}: a menu places itself without the menu rule that keeps it in the window`,
    );
  // A menu keeps the focus, so it names the item the keys chose for a screen reader.
  if (menu && source.includes("data-active") && !source.includes("aria-activedescendant"))
    violations.push(`${file}: a menu never names its chosen item as its active descendant`);
  return violations;
}

/**
 * The violations of an input card's stylesheet: its ring for the field waits for focus that came
 * from the keyboard, and it draws one at all.
 */
export function keyboardRingViolations(css, stylesheet) {
  if (!INPUT_CARDS.has(stylesheet)) return [];
  const rings = [...withoutComments(css).matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)].filter(
    ([, selector, body]) =>
      /:has\([^)]*:focus/u.test(selector) &&
      /(?:^|[;\s])outline\s*:\s*(?![\s0]|none\b)/u.test(body),
  );
  if (rings.length === 0) return [`${stylesheet}: an input card draws no ring for its field`];
  return rings
    .filter(([, selector]) => !selector.includes("[data-keyboard-focus]"))
    .map(
      ([, selector]) =>
        `${stylesheet}: ${selector.trim()} rings the field on a press of the pointer, not only from the keyboard`,
    );
}

/** The classes a stylesheet lets scroll. */
export function scrollingClasses(css) {
  const classes = new Set();
  for (const [, selector, body] of withoutComments(css).matchAll(/([^{}@;]+)\{([^{}]*)\}/gu))
    if (SCROLLS.test(body))
      for (const [, name] of selector.matchAll(/\.([\w-]+)\s*(?:,|$)/gu)) classes.add(name);
  return classes;
}

/**
 * The violations of one stylesheet's scrolling classes: each draws a ring for its focus, and each
 * component that renders it makes it focusable, with `useScrollFocus`, `useScrollSides`, which
 * includes it, or a `tabIndex` of its own.
 */
export function scrollViolations(css, stylesheet, components) {
  const violations = [];
  for (const name of scrollingClasses(css)) {
    if (SCROLLS_THROUGH_ITS_CONTROLS.has(`${stylesheet} .${name}`)) continue;
    if (!drawsRing(withoutComments(css), name))
      violations.push(`${stylesheet}: .${name} scrolls but draws no focus ring`);
    for (const { file, source, styles } of components)
      if (
        new RegExp(`\\b${styles}\\.${name}\\b`, "u").test(source) &&
        !/useScrollFocus|useScrollSides|tabIndex=\{0\}/u.test(source)
      )
        violations.push(`${file}: .${name} scrolls but cannot take the focus`);
  }
  return violations;
}

/** Every violation in the interface's components and stylesheets. */
export async function checkFocus(root) {
  const stylesheets = new Map();
  for await (const path of interfaceFiles(root, /\.css$/u))
    stylesheets.set(path, await readFile(path, "utf8"));
  const { sources, sourceOf } = await interfaceModules(root);
  const components = [...sources]
    .filter(([path]) => path.endsWith(".tsx"))
    .map(([path, source]) => ({ path, file: relative(root, path), source }));
  const named = [
    ...filesOfClasses(SCROLLS_THROUGH_ITS_CONTROLS),
    ...filesOfClasses(CARD_FIELDS),
    ...INPUT_CARDS,
  ];
  const violations = await missingFiles(root, named, "focus");
  for (const { path, file, source } of components) {
    violations.push(...overlayViolations(source, file));
    violations.push(
      ...ringViolations(source, path, (css) => stylesheets.get(css) ?? "", sourceOf, root).map(
        (violation) => violation.replace(path, file),
      ),
    );
  }
  for (const [path, css] of stylesheets) {
    const users = components.flatMap(({ path: component, file, source }) =>
      [...stylesheetsOf(source, component)]
        .filter(([, stylesheet]) => stylesheet === path)
        .map(([styles]) => ({ file, source, styles })),
    );
    violations.push(...scrollViolations(css, relative(root, path), users));
    violations.push(...keyboardRingViolations(css, relative(root, path)));
  }
  return violations;
}
