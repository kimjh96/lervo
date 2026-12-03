// The stylesheet check for the ADE motion principles: durations and easings come from the motion
// tokens, only opacity, transform, and control colors move, keyframes animate only opacity,
// transform, the working line's background position, and backdrop blurs, and no element with a
// backdrop blur fades in (ADE motion, "Verification"; ADE craft rules, 19).
import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";

const MOVING = new Set([
  "opacity",
  "transform",
  "background-color",
  "border-color",
  "color",
  // The sidebar list's scroll edges fade its rows with a mask, which needs no color on the glass;
  // an edge's fade opens and closes by its mask length over `change` (ADE motion, "Scroll edges").
  // It repaints only the list's mask, and only when an edge starts or stops hiding rows.
  "--scroll-edge-top",
  "--scroll-edge-bottom",
]);
// The working line's highlight moves across its text with `background-position`; it repaints
// only that line while an agent works (ADE motion, "Working status"). The image viewer's blur
// eases in and out with `backdrop-filter`: WebKit draws no backdrop blur while an element's opacity
// animates and switches it on at the end, so a fading blur would snap (ADE motion, "Overlays").
const KEYFRAMED = new Set(["opacity", "transform", "background-position", "backdrop-filter"]);
// A glass surface that closes leaves by its tint, its blur's radius, its edge's light, and its
// shadow, never by its own opacity (ADE motion, principle 13): a keyframe that animates the blur may
// also animate these.
const GLASS_CLOSING = new Set(["background-color", "border-color", "box-shadow"]);
const LITERAL_TIME = /(?<![\w-])\d*\.?\d+m?s\b/u;
const LITERAL_EASING = /(?<![\w-])(?:ease(?:-in|-out|-in-out)?|linear|cubic-bezier\(|steps\()/u;

/**
 * Nothing appears or leaves in a frame (ADE motion, principle 11): every arrival runs over `enter`
 * and every leaving over `leave`, both on the fade easing, which starts and ends slowly, so no
 * fade pops in during its first frames or drops out in its last.
 */
const ARRIVALS = /\blervo-(?:appear|arrive)\b/u;
const LEAVINGS = /\blervo-leave\b/u;

function fadeViolations(property, value, file) {
  if (property !== "animation") return [];
  const easing = value.includes("--motion-easing-fade");
  if (ARRIVALS.test(value) && (!value.includes("--motion-duration-enter") || !easing))
    return [`${file}: an arrival runs over something other than enter on the fade easing`];
  if (LEAVINGS.test(value) && (!value.includes("--motion-duration-leave") || !easing))
    return [`${file}: a leaving runs over something other than leave on the fade easing`];
  return [];
}

/** Fades that start from nothing: the shared arrivals, and keyframes whose start sets opacity. */
const SHARED_FADE_INS = new Set(["lervo-appear", "lervo-arrive"]);

function fadeInKeyframes(source) {
  const names = new Set(SHARED_FADE_INS);
  for (const match of source.matchAll(
    /@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*[^{}]*)\}/gu,
  )) {
    const [, name, body] = match;
    if (/(?:from|0%)\s*\{[^}]*\bopacity\s*:/u.test(body)) names.add(name);
  }
  return names;
}

/**
 * An element with a backdrop blur never fades in (ADE craft rules, 14): WebKit draws no backdrop
 * blur on an element whose opacity animates, so its glass would show unblurred and then snap. It
 * keeps its glass from the first frame and fades its content instead.
 */
function blurFadeViolations(source, file) {
  const fadeIns = fadeInKeyframes(source);
  const violations = [];
  for (const [, selector, body] of source.matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)) {
    if (!/backdrop-filter\s*:\s*(?!none)/u.test(body)) continue;
    const animation = /animation(?:-name)?\s*:\s*([^;]+)/u.exec(body);
    const names = animation?.[1].match(/[\w-]+/gu) ?? [];
    if (names.some((name) => fadeIns.has(name)))
      violations.push(`${file}: ${selector.trim()} fades in an element with a backdrop blur`);
  }
  return violations;
}

/** Keyframes that end faded out: the shared leaving, and keyframes whose end sets opacity. */
function fadeOutKeyframes(source) {
  const names = new Set(["lervo-leave"]);
  for (const [, name, body] of source.matchAll(
    /@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*[^{}]*)\}/gu,
  ))
    if (/(?:to|100%)\s*\{[^}]*\bopacity\s*:/u.test(body)) names.add(name);
  return names;
}

/**
 * A glass surface that closes or leaves keeps its glass to its last frame (ADE motion, principle
 * 13; craft rules, 14): WebKit draws no backdrop blur on an element whose opacity animates, so a
 * surface faded out by its opacity drops its blur in its first frame. It leaves by
 * `lervo-glass-close` instead, while what it holds fades. On 2026-12-04 menus and sheets still sank
 * by their opacity.
 */
function glassClosingViolations(source, file) {
  const glass = new Set();
  for (const [, selector, body] of source.matchAll(/([^{}@;]+)\{([^{}]*)\}/gu))
    if (/backdrop-filter\s*:\s*(?!none)/u.test(body))
      for (const [, name] of selector.matchAll(/\.([\w-]+)/gu)) glass.add(name);
  const fadeOuts = fadeOutKeyframes(source);
  const violations = [];
  for (const [, selector, body] of source.matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)) {
    for (const part of selector.split(",")) {
      if (!/\[data-(?:closing|leaving)\]/u.test(part)) continue;
      // The surface the rule styles: the last compound of the selector.
      const subject = part.trim().split(/\s+/u).at(-1) ?? "";
      const classes = [...subject.matchAll(/\.([\w-]+)/gu)].map((match) => match[1]);
      if (!classes.some((name) => glass.has(name))) continue;
      const animation = /animation(?:-name)?\s*:\s*([^;]+)/u.exec(body);
      const names = animation?.[1].match(/[\w-]+/gu) ?? [];
      if (names.some((name) => fadeOuts.has(name)))
        violations.push(`${file}: ${part.trim()} closes a glass surface by its opacity`);
    }
  }
  return violations;
}

/** The violations in one stylesheet's text. */
export function motionViolations(css, file) {
  const violations = [];
  const source = css.replace(/\/\*[\s\S]*?\*\//gu, "");
  for (const match of source.matchAll(
    /(?:^|[;{\s])(transition(?:-[a-z]+)?|animation(?:-[a-z]+)?)\s*:\s*([^;}]+)/gmu,
  )) {
    const [, property, value] = match;
    violations.push(...fadeViolations(property, value, file));
    const plain = value.replaceAll(/var\([^)]*\)/gu, "");
    if (LITERAL_TIME.test(plain))
      violations.push(`${file}: ${property} uses a duration that is not a motion token`);
    if (LITERAL_EASING.test(plain))
      violations.push(`${file}: ${property} uses an easing that is not a motion token`);
    if (property === "transition" || property === "transition-property") {
      for (const part of plain.split(",")) {
        const name = part.trim().split(/\s+/u)[0];
        if (name === "none" || name === undefined || name.length === 0) continue;
        if (!MOVING.has(name)) violations.push(`${file}: transition moves ${name}`);
      }
    }
  }
  for (const match of source.matchAll(
    /@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*[^{}]*)\}/gu,
  )) {
    const [, name, body] = match;
    const glass = /backdrop-filter\s*:/u.test(body);
    for (const declaration of body.matchAll(/([a-z-]+)\s*:/gu)) {
      if (KEYFRAMED.has(declaration[1]) || (glass && GLASS_CLOSING.has(declaration[1]))) continue;
      violations.push(`${file}: @keyframes ${name} animates ${declaration[1]}`);
    }
  }
  violations.push(...blurFadeViolations(source, file));
  violations.push(...glassClosingViolations(source, file));
  return violations;
}

async function* stylesheets(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* stylesheets(path);
    else if (entry.name.endsWith(".css") && !path.includes("/generated/")) yield path;
  }
}

/** Every violation in the interface's stylesheets. */
export async function checkMotion(root) {
  const violations = [];
  for await (const path of stylesheets(join(root, "src")))
    violations.push(...motionViolations(await readFile(path, "utf8"), relative(root, path)));
  return violations;
}
