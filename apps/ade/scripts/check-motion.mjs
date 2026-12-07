// The stylesheet check for the ADE motion principles: durations and easings come from the motion
// tokens, only opacity, transform, and control colors move, keyframes animate only opacity,
// transform, the working line's background position, and backdrop blurs, and no element with a
// backdrop blur fades in, and glass opens only as its closing played backwards (ADE motion,
// "Verification"; ADE craft rules, 19). It also reads the components, so glass drawn inside a view
// carries the mark the view's crossing keeps whole.
import { readFile } from "node:fs/promises";
import { relative } from "node:path";

import { interfaceFiles } from "./interface-sources.mjs";
import { interfaceModules, openingTags, rulesOf, stylesheetsOf } from "./jsx-controls.mjs";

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
// A glass surface that closes leaves by its tint, its blur's radius, and its shadow, never by its own
// opacity (ADE motion, principle 13): a keyframe that animates the blur may also animate these.
const GLASS_CLOSING = new Set(["background-color", "box-shadow"]);
const LITERAL_TIME = /(?<![\w-])\d*\.?\d+m?s\b/u;
const LITERAL_EASING = /(?<![\w-])(?:ease(?:-in|-out|-in-out)?|linear|cubic-bezier\(|steps\()/u;

/**
 * Nothing appears or leaves in a frame (ADE motion, principle 11): every arrival runs over `enter`
 * and every leaving over `leave`, all on the fade easing, which starts and ends slowly, so no fade
 * pops in during its first frames or drops out in its last. `ViewPresence` still fades a view that
 * another replaces over `change` until it crosses on one clock (rule 3; pli_ea6b0b25), so a leaving
 * may run over `change` too.
 */
const ARRIVALS = /\blervo-(?:appear|arrive|glass-open)\b/u;
const LEAVINGS = /\blervo-(?:leave|glass-close)\b/u;

function fadeViolations(property, value, file) {
  if (property !== "animation") return [];
  const easing = value.includes("--motion-easing-fade");
  if (ARRIVALS.test(value) && (!value.includes("--motion-duration-enter") || !easing))
    return [`${file}: an arrival runs over something other than enter on the fade easing`];
  const over = ["--motion-duration-leave", "--motion-duration-change"];
  if (LEAVINGS.test(value) && (!over.some((token) => value.includes(token)) || !easing))
    return [`${file}: a leaving runs over something other than leave or change on the fade easing`];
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
 * opens by its glass instead, its tint, its blur's radius, and its shadow rising from nothing
 * (`lervo-glass-open`), and fades its content.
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

/** The surfaces of a stylesheet that are glass: a rule that tints them and blurs their backdrop. */
function glassSurfaces(source) {
  const surfaces = new Set();
  for (const [, selector, body] of source.matchAll(/([^{}@;]+)\{([^{}]*)\}/gu))
    if (/backdrop-filter\s*:\s*(?!none)/u.test(body) && /background(?:-color)?\s*:/u.test(body))
      for (const part of selector.split(","))
        for (const [, name] of (part.trim().split(/\s+/u).at(-1) ?? "").matchAll(/\.([\w-]+)/gu))
          surfaces.add(name);
  return surfaces;
}

/**
 * Glass opens as its closing played backwards (ADE motion, principle 13): its tint, its blur's
 * radius, and its shadow rise from nothing over `enter` on the fade easing (`lervo-glass-open`),
 * on the clock of the content that fades in. Until 2026-12-07 menus, popovers, and sheets showed
 * their whole glass in the first frame and scaled over `change` on the decelerating easing, so an
 * empty pane popped in ahead of its words. A stylesheet that closes glass by `lervo-glass-close`
 * opens it by `lervo-glass-open`, and a glass surface that animates as it opens runs nothing else.
 */
function glassOpeningViolations(source, file) {
  const violations = [];
  if (/\blervo-glass-close\b/u.test(source) && !/\blervo-glass-open\b/u.test(source))
    violations.push(
      `${file}: glass closes by lervo-glass-close but never opens by lervo-glass-open`,
    );
  const surfaces = glassSurfaces(source);
  for (const [, selector, body] of source.matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)) {
    const animation = /animation(?:-name)?\s*:\s*([^;]+)/u.exec(body)?.[1].trim();
    if (animation === undefined || animation === "none") continue;
    for (const part of selector.split(",")) {
      if (/\[data-(?:closing|leaving)\]/u.test(part)) continue;
      const subject = part.trim().split(/\s+/u).at(-1) ?? "";
      if (![...subject.matchAll(/\.([\w-]+)/gu)].some(([, name]) => surfaces.has(name))) continue;
      if (!/\blervo-glass-open\b/u.test(animation))
        violations.push(
          `${file}: ${part.trim()} opens a glass surface by something other than its glass`,
        );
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
  violations.push(...glassOpeningViolations(source, file));
  return violations;
}

/** The classes a stylesheet draws glass on: a rule whose subject is the class blurs the backdrop. */
export function glassClasses(css) {
  const classes = new Set();
  for (const { selector, body } of rulesOf(css)) {
    if (!/backdrop-filter\s*:\s*blur\(var\(/u.test(body)) continue;
    for (const part of selector.split(",")) {
      const subject = /\.([\w-]+)[^\s>+~.]*$/u.exec(
        part
          .trim()
          .split(/[\s>+~]+/u)
          .at(-1) ?? "",
      );
      if (subject !== null) classes.add(subject[1]);
    }
  }
  return classes;
}

/**
 * Glass drawn inside a view carries `data-glass` (ADE motion, "Changing views"): a view never fades
 * as a whole, only its parts without glass, so unmarked glass would fade with a part and lose its
 * blur. Glass a component portals out of the view, such as a menu or a sheet, needs no mark.
 * `cssOf` reads a stylesheet by its path, `sourceOf` a module by its path without extension, and
 * `shown` names the file in a violation.
 */
export function glassMarkViolations(source, file, cssOf, sourceOf = () => undefined, shown = file) {
  if (/\bcreatePortal\(/u.test(source)) return [];
  const violations = [];
  for (const [name, path] of stylesheetsOf(source, file, sourceOf)) {
    const glass = glassClasses(cssOf(path) ?? "");
    for (const [tag, attributes] of openingTags(source, "[a-z][a-z0-9]*"))
      for (const [, reader, used] of attributes.matchAll(/\b(\w+)\.([\w]+)/gu))
        if (reader === name && glass.has(used) && !/\bdata-glass\b/u.test(attributes))
          violations.push(`${shown}: <${tag}> styled .${used} draws glass without data-glass`);
  }
  return violations;
}

/** Every violation in the interface's stylesheets and in the glass its components draw. */
export async function checkMotion(root) {
  const violations = [];
  const css = new Map();
  for await (const path of interfaceFiles(root, /\.css$/u)) {
    css.set(path, await readFile(path, "utf8"));
    violations.push(...motionViolations(css.get(path), relative(root, path)));
  }
  const { sources, sourceOf } = await interfaceModules(root);
  for (const [path, source] of sources)
    if (path.endsWith(".tsx"))
      violations.push(
        ...glassMarkViolations(
          source,
          path,
          (stylesheet) => css.get(stylesheet),
          sourceOf,
          relative(root, path),
        ),
      );
  return violations;
}
