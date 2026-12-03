// The component check for keyboard focus (ADE design system, "Accessibility"; ADE craft rules,
// 19): every control a key can reach draws a focus ring, and every region that scrolls can take
// the focus, so the arrow keys scroll it. WebKit never focuses a scrolling region by itself.
import { readFile, readdir } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";

/**
 * Scrolling regions that need no focus of their own, each with why: every row in them is a
 * control, so moving the focus through the rows scrolls the region.
 */
const SCROLLS_THROUGH_ITS_CONTROLS = new Set([
  "src/features/workspaces/view/WorkspaceList.module.css .list",
]);

const SCROLLS = /(?:^|[;{\s])overflow(?:-[xy])?\s*:\s*(?:auto|scroll)\b/u;

/** The opening tags of the controls in a component, braces balanced, so a prop's arrow body never ends a tag early. */
function* controls(source) {
  for (const start of source.matchAll(/<(button|select|input|textarea)\b/gu)) {
    let depth = 0;
    let quote = null;
    for (let index = start.index + start[0].length; index < source.length; index += 1) {
      const character = source[index];
      if (quote !== null) {
        if (character === quote) quote = null;
      } else if (character === '"' || character === "'" || character === "`") quote = character;
      else if (character === "{") depth += 1;
      else if (character === "}") depth -= 1;
      else if (character === ">" && depth === 0) {
        yield [start[1], source.slice(start.index + start[0].length, index)];
        break;
      }
    }
  }
}

const withoutComments = (css) => css.replace(/\/\*[\s\S]*?\*\//gu, "");

/** The stylesheet modules a component imports, by the name it reads them with. */
function stylesheetsOf(source, file) {
  return new Map(
    [...source.matchAll(/import (\w+) from "(\.[^"]+\.module\.css)"/gu)].map(([, name, path]) => [
      name,
      resolve(dirname(file), path),
    ]),
  );
}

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
      (/(?:^|[;\s])outline\s*:\s*(?![\s0]|none\b)/u.test(body) ||
        /box-shadow\s*:[^;]*--focus-ring-width/u.test(body)),
  );
}

/**
 * The violations in one component: a control that a key reaches, styled by a stylesheet class
 * without a ring for its focus. A control kept out of the focus order (`tabIndex={-1}`), such as a
 * menu's item under the menu's own focus, needs none.
 */
export function ringViolations(source, file, readStylesheet) {
  const violations = [];
  const stylesheets = stylesheetsOf(source, file);
  for (const [tag, attributes] of controls(source)) {
    if (/tabIndex=\{-1\}/u.test(attributes)) continue;
    const styled = /className=\{(\w+)\.(\w+)\}/u.exec(attributes);
    if (styled === null || !stylesheets.has(styled[1])) continue;
    const css = withoutComments(readStylesheet(stylesheets.get(styled[1])));
    if (!drawsRing(css, styled[2]))
      violations.push(`${file}: <${tag}> styled .${styled[2]} draws no focus ring`);
  }
  return violations;
}

/**
 * The violations in one component: an overlay that takes the focus, a dialog or a menu drawn in a
 * portal, gives it back to the control that opened it when it closes (`useFocusReturn`).
 */
export function overlayViolations(source, file) {
  const takesFocus = /role="(?:dialog|menu)"/u.test(source) && source.includes("createPortal(");
  return takesFocus && !source.includes("useFocusReturn(")
    ? [`${file}: an overlay that takes the focus never gives it back`]
    : [];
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
 * component that renders it makes it focusable, with `useScrollFocus` or a `tabIndex` of its own.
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
        !/useScrollFocus|tabIndex=\{0\}/u.test(source)
      )
        violations.push(`${file}: .${name} scrolls but cannot take the focus`);
  }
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

/** Every violation in the interface's components and stylesheets. */
export async function checkFocus(root) {
  const stylesheets = new Map();
  for await (const path of files(join(root, "src"), /\.css$/u))
    stylesheets.set(path, await readFile(path, "utf8"));
  const components = [];
  for await (const path of files(join(root, "src"), /\.tsx$/u))
    components.push({ path, file: relative(root, path), source: await readFile(path, "utf8") });
  const violations = [];
  for (const { path, file, source } of components) {
    violations.push(...overlayViolations(source, file));
    violations.push(
      ...ringViolations(source, path, (css) => stylesheets.get(css) ?? "").map((violation) =>
        violation.replace(path, file),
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
  }
  return violations;
}
