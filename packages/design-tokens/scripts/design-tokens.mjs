// Turns the DTCG token file into the CSS custom properties, the motion durations, and the sizes
// script needs. Components and themes read only these outputs (ADE design system, "Tokens").

/** Groups that never reach the stylesheet: the primitives. */
const NOT_IN_CSS = new Set(["palette"]);
const ALIAS = /^\{([^}]+)\}$/u;

/** The value of the token at a dotted `path`, with its own aliases resolved. */
function lookup(tokens, path, seen) {
  const token = path.split(".").reduce((group, key) => group?.[key], tokens);
  if (token === undefined || !("$value" in token))
    throw new Error(`Unknown token alias {${path}}.`);
  if (seen.has(path)) throw new Error(`Circular token alias {${path}}.`);
  return resolve(tokens, token.$value, new Set([...seen, path]));
}

/** `value` with every DTCG alias, such as `{palette.blue.600}`, replaced by what it names. */
export function resolve(tokens, value, seen = new Set()) {
  if (typeof value === "string") {
    const alias = ALIAS.exec(value);
    return alias === null ? value : lookup(tokens, alias[1], seen);
  }
  if (Array.isArray(value)) return value.map((item) => resolve(tokens, item, seen));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, resolve(tokens, item, seen)]),
    );
  return value;
}

function* leaves(group, path = []) {
  for (const [key, value] of Object.entries(group)) {
    if (key.startsWith("$")) continue;
    if (value !== null && typeof value === "object" && "$value" in value)
      yield [[...path, key], value];
    else if (value !== null && typeof value === "object") yield* leaves(value, [...path, key]);
  }
}

const kebab = (part) => part.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
const property = (path) => `--${path.map(kebab).join("-")}`;

/**
 * A shadow a mode leaves out. Components list a shadow token after their own ring, as in
 * `inset 0 0 0 1px …, var(--shadow-raised)`, and `none` in such a list makes the whole
 * declaration invalid, which dropped the ring in dark mode. A shadow token is never `none`.
 */
const NO_SHADOW = "0 0 0 transparent";

function cssValue(token, value) {
  if (token.$type === "shadow" && String(value).trim() === "none")
    throw new Error(
      `A shadow token is never "none": a list that names it after a ring drops the whole box-shadow. Write "${NO_SHADOW}".`,
    );
  if (token.$type === "fontFamily")
    return value.map((name) => (name.includes(" ") ? `"${name}"` : name)).join(", ");
  if (token.$type === "cubicBezier") return `cubic-bezier(${value.join(", ")})`;
  return String(value);
}

function declarations(tokens, mode) {
  const lines = [];
  for (const [path, token] of leaves(tokens)) {
    if (NOT_IN_CSS.has(path[0])) continue;
    const modes = token.$extensions?.["dev.lervo.modes"];
    if (mode !== null && modes === undefined) continue;
    const raw = mode === null ? (modes ? modes.light : token.$value) : modes[mode];
    const value = resolve(tokens, raw);
    if (token.$type === "typography") {
      lines.push(`  ${property(path)}-size: ${value.fontSize};`);
      lines.push(`  ${property(path)}-weight: ${value.fontWeight};`);
      lines.push(`  ${property(path)}-line-height: ${value.lineHeight};`);
      if (value.letterSpacing !== undefined)
        lines.push(`  ${property(path)}-letter-spacing: ${value.letterSpacing};`);
    } else lines.push(`  ${property(path)}: ${cssValue(token, value)};`);
  }
  return lines.join("\n");
}

const indent = (text) =>
  text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");

/**
 * The selector of an override that holds in both modes. It matches the dark block's specificity,
 * and the override comes after it, so it wins whichever mode applies; a bare `:root` loses to the
 * OS dark block, which left increased contrast and reduced transparency without effect in dark.
 */
const EVERY_MODE = `:root,\n  :root:not([data-theme="light"])`;

/** The generated stylesheet: light by default, dark from the OS or `data-theme`. */
export function renderTokenCss(tokens) {
  return `/* Generated from tokens.json by scripts/build-tokens.mjs. Do not edit. */
:root {
${declarations(tokens, null)}
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
${indent(declarations(tokens, "dark"))}
  }
}

:root[data-theme="dark"] {
${declarations(tokens, "dark")}
}

/* Increased contrast: an opaque window tint, secondary text a step darker or lighter, stronger borders. */
@media (prefers-contrast: more) {
  :root {
${indent(contrastDeclarations(tokens, "light"))}
  }
}

@media (prefers-contrast: more) and (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
${indent(contrastDeclarations(tokens, "dark"))}
  }
}

@media (prefers-contrast: more) {
  :root[data-theme="dark"] {
${indent(contrastDeclarations(tokens, "dark"))}
  }
}

/* Reduced motion means no movement: every duration that moves something becomes instant, and
   only a control's color change keeps its time (ADE motion, principle 9). */
@media (prefers-reduced-motion: reduce) {
  ${EVERY_MODE} {
${indent(overrideDeclarations(tokens, "dev.lervo.reducedMotion"))}
  }
}

/* Reduced transparency means opaque surfaces: every glass layer and the window's tint become the
   opaque surface and no blur remains, while a modal's veil keeps its strength over the unblurred
   window (ADE craft rules, 4). */
@media (prefers-reduced-transparency: reduce) {
  ${EVERY_MODE} {
${indent(overrideDeclarations(tokens, "dev.lervo.reducedTransparency"))}
  }
}
`;
}

/** The overrides of tokens that name a value for increased contrast. */
function contrastDeclarations(tokens, mode) {
  const lines = [];
  for (const [path, token] of leaves(tokens)) {
    const contrast = token.$extensions?.["dev.lervo.contrast"];
    if (contrast === undefined) continue;
    lines.push(`  ${property(path)}: ${cssValue(token, resolve(tokens, contrast[mode]))};`);
  }
  return lines.join("\n");
}

/**
 * The overrides of tokens that name one value for an OS setting in `extension`. An alias of
 * another stylesheet token stays a reference to it, so the override follows the mode.
 */
function overrideDeclarations(tokens, extension) {
  const lines = [];
  for (const [path, token] of leaves(tokens)) {
    const value = token.$extensions?.[extension];
    if (value === undefined) continue;
    const alias = typeof value === "string" ? ALIAS.exec(value) : null;
    const css =
      alias !== null && !NOT_IN_CSS.has(alias[1].split(".")[0])
        ? `var(${property(alias[1].split("."))})`
        : cssValue(token, resolve(tokens, value));
    lines.push(`  ${property(path)}: ${css};`);
  }
  return lines.join("\n");
}

/**
 * The easings script drives motion with: it moves space and turns fades on the fade easing alone.
 * The other curves stay in the stylesheet, so the interface's bundle carries none it never reads
 * (ADE performance, "Size").
 */
const SCRIPT_EASINGS = new Set(["fade"]);

/**
 * The motion durations in milliseconds and the script easings, for motion that script drives, such
 * as streamed text and moving space.
 */
export function renderMotion(tokens) {
  const durations = Object.fromEntries(
    Object.entries(tokens.motion.duration).map(([name, token]) => [
      `${name}Ms`,
      Number.parseFloat(token.$value),
    ]),
  );
  const easings = Object.fromEntries(
    Object.entries(tokens.motion.easing)
      .filter(([name]) => SCRIPT_EASINGS.has(name))
      .map(([name, token]) => [
        `${name}Easing`,
        `cubic-bezier(${token.$value.map((value) => String(value)).join(", ")})`,
      ]),
  );
  const body = JSON.stringify({ ...durations, ...easings }, null, 2);
  return `// Generated from tokens.json by scripts/build-tokens.mjs. Do not edit.\nexport const motion = ${body} as const;\n`;
}

/** The sizes script needs, in pixels, such as the icon sizes components pass to an SVG. */
export function renderSizes(tokens) {
  // The groups that TypeScript lays out with: icons, the spacing scale, and images in a message.
  const group = (values) =>
    Object.fromEntries(
      Object.entries(values)
        .filter(([name]) => !name.startsWith("$"))
        .map(([name, token]) => [name, Number.parseFloat(resolve(tokens, token.$value))]),
    );
  // Each type role's line in pixels, its size times its line height, for script that estimates a
  // block's height before it is measured.
  const lines = Object.fromEntries(
    Object.entries(tokens.type)
      .filter(([name]) => !name.startsWith("$"))
      .map(([name, token]) => {
        const { fontSize, lineHeight } = resolve(tokens, token.$value);
        return [name, Math.round(Number.parseFloat(fontSize) * Number(lineHeight) * 100) / 100];
      }),
  );
  const body = JSON.stringify(
    {
      icon: group(tokens.size.icon),
      space: group(tokens.space),
      image: group(tokens.size.image),
      line: lines,
    },
    null,
    2,
  );
  return `// Generated from tokens.json by scripts/build-tokens.mjs. Do not edit.\nexport const sizes = ${body} as const;\n`;
}
