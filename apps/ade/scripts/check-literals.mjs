// The stylesheet and component check for the design system's value rule: every color, size,
// radius, type value, weight, opacity, and offset in a component comes from a token (ADE design
// system, "Rules for values"). Allowed without a token: 0, 1px hairlines, 100% and 0%, auto,
// opacity 0 and 1, transparent, currentColor, alpha-only mask colors, and the collapse breakpoint
// in a media query, which CSS cannot read from a custom property.
import { readFile } from "node:fs/promises";
import { relative } from "node:path";

import { CATALOG, INTERFACE_SOURCES, interfaceFiles } from "./interface-sources.mjs";
import { readTokens } from "./token-file.mjs";

const COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|lab)\(/iu;
const LENGTH = /(?<![\w.])(-?\d*\.?\d+)(px|em|rem)\b/gu;
const SIZING = /^(?:width|height|min-width|min-height|max-width|max-height|flex-basis)$/u;
const PERCENT = /(?<![\w.-])(\d*\.?\d+)%/gu;
const NUMERIC =
  /^(?:font-size|line-height|font-weight|letter-spacing|opacity|z-index|border-radius)$/u;
const MASK = /^(?:mask|mask-image|-webkit-mask|-webkit-mask-image)$/u;
// Every scroll edge fades over one length (ADE design system, "Space and layout"): the
// fade length is the scroll edge token, and each edge takes the fade length or none.
const SCROLL_EDGE = new Map([
  ["--scroll-edge", /^var\(--size-scroll-edge\)$/u],
  ["--scroll-edge-top", /^(?:var\(--scroll-edge\)|0(?:px)?)$/u],
  ["--scroll-edge-bottom", /^(?:var\(--scroll-edge\)|0(?:px)?)$/u],
  ["--scroll-edge-left", /^(?:var\(--scroll-edge\)|0(?:px)?)$/u],
  ["--scroll-edge-right", /^(?:var\(--scroll-edge\)|0(?:px)?)$/u],
]);
const VIEWPORT = /(?<![\w.])(\d*\.?\d+)(vh|vw|dvh|svh|lvh)\b/gu;
/**
 * One token in a mix strength. A fallback, as in `var(--x, 0.1)`, is a literal and does not count
 * (Bora, #1575), and neither does a share of a token, such as half of it.
 */
const TOKEN_TERM = String.raw`var\(--[\w-]+\)`;
/** A mix strength made of tokens alone: one token, or tokens added and subtracted, times 100%. */
const TOKEN_STRENGTH = new RegExp(
  String.raw`calc\(\s*(?:${TOKEN_TERM}|\(\s*${TOKEN_TERM}(?:\s*[-+]\s*${TOKEN_TERM})+\s*\))\s*\*\s*100%\s*\)`,
  "gu",
);
/** Functions whose literal argument is a design value; each one's neutral value is allowed. */
const FUNCTIONS =
  /\b(scale|scaleX|scaleY|brightness|saturate|contrast|blur)\(\s*(-?\d*\.?\d+)(px)?\s*\)/gu;
const NEUTRAL = {
  scale: 1,
  scaleX: 1,
  scaleY: 1,
  brightness: 1,
  saturate: 1,
  contrast: 1,
  blur: 0,
};

/** The text of each `color-mix(...)` call in a value, parentheses balanced. */
function colorMixes(value) {
  const calls = [];
  for (const start of value.matchAll(/color-mix\(/gu)) {
    let depth = 0;
    for (let index = start.index + "color-mix".length; index < value.length; index += 1) {
      if (value[index] === "(") depth += 1;
      else if (value[index] === ")" && --depth === 0) {
        calls.push(value.slice(start.index, index + 1));
        break;
      }
    }
  }
  return calls;
}

/** The violations in one stylesheet's text; `breakpoints` are the media query lengths allowed. */
export function stylesheetViolations(css, file, breakpoints) {
  const violations = [];
  const source = css.replace(/\/\*[\s\S]*?\*\//gu, "");
  for (const media of source.matchAll(/@media([^{]*)\{/gu))
    for (const [length] of media[1].matchAll(LENGTH))
      if (!breakpoints.has(length))
        violations.push(`${file}: @media uses ${length}, which is not a layout breakpoint`);
  const inKeyframes = new Set();
  for (const keyframes of source.matchAll(/@keyframes[^{]*\{((?:[^{}]*\{[^{}]*\})*[^{}]*)\}/gu))
    inKeyframes.add(keyframes[1]);
  for (const match of source.matchAll(/(?:^|[;{\s])(-?-?[a-z-]+)\s*:\s*([^;{}]+)/gmu)) {
    const [, property, value] = match;
    if (SCROLL_EDGE.has(property) && !SCROLL_EDGE.get(property).test(value.trim()))
      violations.push(
        `${file}: ${property} is ${value.trim()}; every scroll edge fades over size.scrollEdge`,
      );
    if (property.startsWith("--")) continue;
    const plain = value.replaceAll(/var\([^)]*\)/gu, "").trim();
    const keyframed = [...inKeyframes].some((body) => body.includes(match[0].trim()));
    if (COLOR.test(plain) && !(MASK.test(property) && /#000\b|black/u.test(plain)))
      violations.push(`${file}: ${property} uses a literal color`);
    for (const [length, number] of plain.matchAll(LENGTH))
      if (!(Number.parseFloat(number) === 0 || length === "1px"))
        violations.push(`${file}: ${property} uses ${length}, which is not a token`);
    // A line height token is unitless, so on its own it is no length: WebKit drops the declaration
    // and the box has no height until its words arrive (2026-12-04, a wait's line).
    if (SIZING.test(property) && /^var\(--type-[a-z-]+-line-height\)$/u.test(value.trim()))
      violations.push(`${file}: ${property} uses a unitless line height as a length`);
    // A mix's strength is a token, written `calc(var(--token) * 100%)` (2026-12-04, mention fills,
    // veils, and tints at 5% to 55%), or a sum or difference of tokens; a number in the sum is
    // still a literal.
    for (const mix of colorMixes(value))
      if (PERCENT.test(mix.replaceAll(TOKEN_STRENGTH, "")))
        violations.push(`${file}: ${property} mixes a color at a strength that is not a token`);
    PERCENT.lastIndex = 0;
    for (const [length, number] of plain.matchAll(VIEWPORT))
      if (Number.parseFloat(number) !== 100)
        violations.push(`${file}: ${property} uses ${length}, which is not a token`);
    for (const [call, name, number] of plain.matchAll(FUNCTIONS))
      if (Number.parseFloat(number) !== NEUTRAL[name])
        violations.push(`${file}: ${property} uses ${call}, which is not a token`);
    if (property === "border-radius")
      for (const [percent] of plain.matchAll(PERCENT))
        violations.push(`${file}: ${property} uses ${percent}, which is not a token`);
    if (SIZING.test(property))
      for (const [percent, number] of plain.matchAll(PERCENT))
        if (Number.parseFloat(number) !== 100 && Number.parseFloat(number) !== 0)
          violations.push(`${file}: ${property} uses ${percent}, which is not a token`);
    if (
      NUMERIC.test(property) &&
      /^-?\d*\.?\d+$/u.test(plain) &&
      !(keyframed && /^[01]$/u.test(plain)) &&
      // Fully hidden and fully shown are states, not design values, as 0 is for a length.
      !(property === "opacity" && /^[01]$/u.test(plain))
    )
      if (!(property === "line-height" && plain === "1"))
        violations.push(`${file}: ${property} uses ${plain}, which is not a token`);
  }
  return violations;
}

/** The violations in one component's source: icon and other sizes passed as numbers. */
export function componentViolations(source, file) {
  return [...source.matchAll(/\bsize=\{\s*\d/gu)].map(
    () => `${file}: a size is passed as a number instead of a token`,
  );
}

/** Every violation in the interface's and the catalog's stylesheets and components. */
export async function checkLiterals(root) {
  const tokens = await readTokens(root, "design value");
  const breakpoints = new Set([tokens.layout.collapseBelow.$value]);
  const violations = [];
  const directories = [...INTERFACE_SOURCES, CATALOG];
  for await (const path of interfaceFiles(root, /\.css$/u, directories))
    violations.push(
      ...stylesheetViolations(await readFile(path, "utf8"), relative(root, path), breakpoints),
    );
  for await (const path of interfaceFiles(root, /\.tsx$/u, directories))
    violations.push(...componentViolations(await readFile(path, "utf8"), relative(root, path)));
  return violations;
}
