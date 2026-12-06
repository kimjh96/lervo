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
import { access, readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";

const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );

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

/** The floating surface's fill, the tint of its glass. */
const FLOATING_FILL = /background(?:-color)?\s*:\s*var\(--color-surface-floating\)/u;

/** Floating glass: the floating surface over a backdrop blur. */
const isGlass = (body) => FLOATING_FILL.test(body) && /backdrop-filter\s*:\s*(?!none)/u.test(body);

/** A menu's or a window's shadow, which lifts a surface onto a floating layer. */
const FLOATING_SHADOW = /box-shadow\s*:[^;]*--shadow-(?:menu|window)\b/u;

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
 * that came from the keyboard, since the card draws its field's ring (`ui/InputCard.tsx`). It
 * marks a focus only in the input card's stylesheet.
 */
const KEYBOARD_FOCUS = { file: "src/ui/InputCard.module.css", pattern: /\[data-keyboard-focus\]/u };

/** An outline that draws a line; `0` and `none` draw none, and its offset alone draws nothing. */
const DRAWN_OUTLINE = /(?:^|;)\s*outline(?:-(?:style|width|color))?\s*:\s*(?!0\b|none\b)\S/u;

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

/** A selector list's parts, split on the commas that no parentheses hold, at any depth. */
function outerParts(selector) {
  const parts = [""];
  let depth = 0;
  for (const character of selector) {
    if (character === "(") depth += 1;
    if (character === ")") depth = Math.max(0, depth - 1);
    if (character === "," && depth === 0) parts.push("");
    else parts[parts.length - 1] += character;
  }
  return parts;
}

/**
 * A selector with what its pseudo-classes hold left out, at any depth, innermost first:
 * `.menu:where(:focus, :not(.x))` reads `.menu:where`, so a focus they hold is never read as the
 * surface's own.
 */
function emptied(part) {
  let flat = part;
  for (let previous = ""; previous !== flat;) {
    previous = flat;
    flat = flat.replaceAll(/\([^()]*\)/gu, "");
  }
  return flat;
}

/**
 * The element each part of a selector styles, read from its last compound with what its pseudo-
 * classes hold left out: its classes and its attributes, each with its value or `null`. `.menu[data-open]`, `.menu:hover`, and `.menu::before`
 * style the menu; `.menu .row` styles the row.
 */
function subjects(selector) {
  return outerParts(selector).map((part) => {
    const flat = emptied(part);
    const last =
      flat
        .trim()
        .split(/\s*[\s>+~]\s*/u)
        .at(-1) ?? "";
    const classes = [...last.matchAll(/\.([\w-]+)/gu)].map(([, name]) => name);
    const attributes = new Map(
      [...last.matchAll(/\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]/gu)].map(([, name, value]) => [
        name,
        value ?? null,
      ]),
    );
    return { part: part.trim(), last, classes, attributes };
  });
}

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

/** The box-shadow values of a rule's declarations. */
const shadows = (body) =>
  [...body.matchAll(/(?:^|;)\s*box-shadow\s*:\s*([^;]+)/gu)].map(([, value]) => value.trim());

/**
 * A line drawn around a floating surface, in any rule that styles it: a border that draws, an
 * outline, or a box-shadow beyond its layer's own, such as an inset 1 px ring. The surface's own
 * focus ring, an outline or a ring under its own `:focus` or `:focus-visible`, or the input card's
 * `data-keyboard-focus`, is the focus, not an edge; a border never is.
 */
function drawsEdge(element, body, file) {
  if (DRAWN_EDGE.test(body)) return true;
  // Read on the compound with what `:has()` or `:is()` hold left out, so a descendant's focus
  // (`.menu:has(:focus)`) is not the surface's own.
  if (FOCUS.test(element.last)) return false;
  if (file === KEYBOARD_FOCUS.file && KEYBOARD_FOCUS.pattern.test(element.last)) return false;
  return (
    DRAWN_OUTLINE.test(body) ||
    shadows(body).some((value) => value !== "none" && !LAYER_SHADOW.test(value))
  );
}

/** The violations in one stylesheet. */
export function elevationViolations(css, file) {
  const window = WINDOWS.has(file);
  const violations = [];
  // A surface floats by the rule that gives it its glass or its layer's shadow, but any other rule
  // on the same element can draw its edge, so the edge is checked on every rule that styles it.
  const floating = [{ glassMarker: true, classes: [], attributes: new Map() }];
  const cards = [];
  for (const { selector, body } of rules(css)) {
    const glass = isGlass(body);
    const into = FLOATING_CARD.test(body)
      ? cards
      : glass || FLOATING_SHADOW.test(body)
        ? floating
        : null;
    if (into !== null) into.push(...subjects(selector).filter(({ classes }) => classes.length > 0));
  }
  for (const { selector, body } of rules(css)) {
    if (window && /--shadow-menu\b/u.test(body))
      violations.push(`${file}: ${selector} is a window over the app but takes shadow.menu`);
    if (!window && /--shadow-window\b/u.test(body))
      violations.push(`${file}: ${selector} is a menu's kind of surface but takes shadow.window`);
    const glass = isGlass(body);
    // The floating fill is the glass's tint: alone, on a surface that does not float, it is a
    // sheer patch with nothing blurred behind it (surface audit, pli_e4f080ee).
    if (FLOATING_FILL.test(body) && !glass)
      violations.push(`${file}: ${selector} takes the floating surface without its glass`);
    if (glass && !FLOATING_SHADOW.test(body))
      violations.push(`${file}: ${selector} floats on glass without its layer's shadow`);
    // Floating glass, any surface on a floating layer's shadow, and a floating card, such as the
    // question card docked above the reply card, take their shape from that shadow alone: a line
    // around one read as a band apart from its body (ADE craft rules, 1; owner, 2026-12-06).
    for (const element of subjects(selector)) {
      const { part } = element;
      if (!drawsEdge(element, body, file)) continue;
      if (cards.some((surface) => styles(element, surface)))
        violations.push(`${file}: ${part} is a floating card with a drawn edge`);
      else if (floating.some((surface) => styles(element, surface)))
        violations.push(`${file}: ${part} floats with a drawn edge`);
    }
    const card = FLOATING_CARD.test(body);
    if (card && !/box-shadow\s*:[^;]*--shadow-floating-card\b/u.test(body))
      violations.push(`${file}: ${selector} is a floating card without shadow.floatingCard`);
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
  // A named stylesheet that is gone would let its surface pass unseen, as when the design system
  // moves (ADR-0742), so each one the check names must be found.
  const named = new Set([...WINDOWS, ...FLOATING_CARDS, ...LAYERS.keys(), KEYBOARD_FOCUS.file]);
  for (const file of named)
    if (!(await exists(join(root, file))))
      violations.push(`${file}: named by the elevation check but missing; move the check with it`);
  for await (const path of stylesheets(join(root, "src")))
    violations.push(...elevationViolations(await readFile(path, "utf8"), relative(root, path)));
  return violations;
}
