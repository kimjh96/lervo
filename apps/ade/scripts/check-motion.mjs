// The stylesheet check for the ADE motion principles: durations and easings come from the motion
// tokens, only opacity, transform, and control colors move, keyframes animate only opacity,
// transform, the working line's background position, and backdrop blurs, and no element with a
// backdrop blur fades in, and glass opens only as its closing played backwards (ADE motion,
// "Verification"; ADE craft rules, 19). It also reads the components, so glass drawn inside a view
// carries the mark the view's crossing keeps whole.
import { readFile } from "node:fs/promises";
import { join, relative } from "node:path";

import { interfaceFiles } from "./interface-sources.mjs";
import { interfaceModules, openingTags, rulesOf, stylesheetsOf } from "./jsx-controls.mjs";
import {
  mainThreadOpacityViolations,
  opacityParts,
  unlayeredBreathViolations,
} from "./motion-registered-opacity.mjs";
import {
  SHARED_MOTION,
  sharedKeyframeCopies,
  sharedKeyframes,
} from "./motion-shared-keyframes.mjs";
import { classesOf, splitOutside, subjectOf } from "./selectors.mjs";
import { glassWearers } from "./shared-glass.mjs";
import { readSheet } from "./stylesheet-read.mjs";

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
// only that line while an agent works (ADE motion, "Working status"). An overlay's blur eases in
// and out with `backdrop-filter`: WebKit draws no backdrop blur while an element's opacity animates
// and switches it on at the end, so a fading blur would snap (ADE motion, "Overlays").
const KEYFRAMED = new Set(["opacity", "transform", "background-position", "backdrop-filter"]);
// A glass surface that closes leaves by its tint, its blur's radius, and its shadow, never by its own
// opacity (ADE motion, principle 13): a keyframe that animates the blur may also animate these.
const GLASS_CLOSING = new Set(["background-color", "box-shadow"]);
// A floating surface's glass is a layer under what it holds, with a cap over it, so the surface moves
// its shadow, and the cap its tint, apart from the blur, by these shared keyframes alone (ADE motion,
// principle 13).
const APART = new Map([
  ["lervo-lift-open", "box-shadow"],
  ["lervo-lift-close", "box-shadow"],
  ["lervo-cap-open", "background-color"],
  ["lervo-cap-close", "background-color"],
]);
/** Each closing of glass with the opening that plays it backwards. */
const GLASS_PAIRS = [
  ["lervo-glass-close", "lervo-glass-open"],
  ["lervo-lift-close", "lervo-lift-open"],
  ["lervo-cap-close", "lervo-cap-open"],
];
/** What moves a floating surface's glass, the surface it lies in, and its cap, always together. */
const GLASS_PARTS = [
  ["lervo-glass-open", "lervo-lift-open", "lervo-cap-open"],
  ["lervo-glass-close", "lervo-lift-close", "lervo-cap-close"],
];
// The stylesheets that may key a blur: the shared glass keyframes and the one overlay motion, so the
// sheet, the image viewer, and a menu never again open by copies that drift apart (pli_003f024e).
const BLUR_OWNERS = new Set([
  "packages/ui/src/motion.css",
  "packages/ui/src/Overlay/Overlay.module.css",
]);
/**
 * A view's stylesheet turns nothing: the one thing in a view that turns is a disclosure's caret,
 * and `DisclosureCaret` in `@lervo/ui` turns it on the clock of what it opens (ADE motion,
 * "Disclosure"). On 2026-12-07 seven views each turned their own caret over `change`, ahead of
 * the space they opened.
 */
const VIEW_STYLESHEET = /(?:^|\/)apps\/ade\/src\//u;
const LITERAL_TIME = /(?<![\w-])\d*\.?\d+m?s\b/iu;
const LITERAL_EASING = /(?<![\w-])(?:ease(?:-in|-out|-in-out)?|linear|cubic-bezier\(|steps\()/iu;

/**
 * A rule that sets a backdrop blur: any `backdrop-filter` but `none`. The space before `none` is
 * read whole, so `backdrop-filter: none` is no glass (Orin, pli_cb33fefb). Every property is read
 * only where a declaration starts with its name: a custom property whose name ends in it, such as
 * `--panel-backdrop-filter`, sets nothing (Bora, pli_cb5beead).
 */
const BLURS = /(?<![\w-])backdrop-filter\s*:(?!\s*none\b)/iu;
/**
 * A selector that styles a closing or leaving surface, with or without a value, in any namespace:
 * `[*|data-closing]` and `[|data-closing]` match the same element (Orin, pli_cb33fefb).
 */
const CLOSING = /\[(?:(?:[\w-]+|\*)?\|)?data-(?:closing|leaving)(?:[~|^$*]?=[^\]]*)?\]/iu;

/**
 * Nothing appears or leaves in a frame (ADE motion, principle 11): every arrival runs over `enter`
 * and every leaving over `leave`, all on the fade easing, which starts and ends slowly, so no fade
 * pops in during its first frames or drops out in its last. Old content that new content replaces
 * in one place leaves over `enter`, on the new content's clock (rule 3), as the launch mark does
 * under the frame.
 */
const ARRIVALS = /\blervo-(?:appear|arrive|glass-open|lift-open|cap-open)\b/u;
const LEAVINGS = /\blervo-(?:leave|glass-close|lift-close|cap-close)\b/u;

function fadeViolations(property, value, file) {
  if (property !== "animation") return [];
  const easing = value.includes("--motion-easing-fade");
  if (ARRIVALS.test(value) && (!value.includes("--motion-duration-enter") || !easing))
    return [`${file}: an arrival runs over something other than enter on the fade easing`];
  const over = ["--motion-duration-leave", "--motion-duration-enter"];
  if (LEAVINGS.test(value) && (!over.some((token) => value.includes(token)) || !easing))
    return [`${file}: a leaving runs over something other than leave or enter on the fade easing`];
  return [];
}

/** Fades that start from nothing: the shared arrivals, and keyframes whose start sets opacity. */
const SHARED_FADE_INS = new Set(["lervo-appear", "lervo-arrive"]);

const KEYFRAMES = /@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*[^{}]*)\}/gu;

/**
 * The properties that move an opacity when a keyframe sets them: opacity itself, the registered
 * numbers an opacity is made of (`parts`), and every number an opacity in `source` reads. A fade
 * made of a number fades the element as much as one made of opacity (Orin, 2026-12-07).
 */
function opacityMovers(source, parts) {
  const movers = new Set(["opacity", ...parts]);
  for (const [, value] of source.matchAll(/(?:^|[;{\s])opacity\s*:\s*([^;{}]+)/gu))
    for (const [, name] of value.matchAll(/var\(\s*(--[\w-]+)/gu)) movers.add(name);
  return movers;
}

/** A CSS percentage token: a sign, digits with or without a fraction, and an exponent. */
const PERCENT = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)%$/iu;

/**
 * The offsets of a keyframe selector list, in percent: `from` is 0 and `to` is 100, in any case,
 * and a percentage in any form CSS reads, such as `1e2%`. A stop this still cannot read is NaN, and
 * every check counts it against the keyframes; `TO` and `1e2%` once read as NaN and let a glass
 * close by its opacity (Orin, 2026-12-07).
 */
function stopOffsets(stops) {
  return stops.split(",").map((stop) => {
    const text = stop.trim().toLowerCase();
    if (text === "from") return 0;
    if (text === "to") return 100;
    const percent = PERCENT.exec(text);
    return percent === null ? Number.NaN : Number(percent[1]);
  });
}

/**
 * The offsets at which the keyframe `body` sets one of `movers`. Stops are read as numbers, so
 * `0.0%` is the start and `50%` is neither end; matching their text let both pass (Orin,
 * 2026-12-07).
 */
function moverOffsets(body, movers) {
  const offsets = [];
  for (const [, stops, declarations] of body.matchAll(/([^{}]*)\{([^{}]*)\}/gu))
    for (const [, property] of declarations.matchAll(/(--[\w-]+|[a-z-]+)\s*:/gu))
      if (movers.has(property)) {
        offsets.push(...stopOffsets(stops));
        break;
      }
  return offsets;
}

/**
 * Keyframes that fade in: the shared arrivals, and keyframes that set an opacity before their end.
 * A stop this cannot read counts as one before the end, so it fails rather than passes.
 */
function fadeInKeyframes(source, movers) {
  const names = new Set(SHARED_FADE_INS);
  for (const [, name, body] of source.matchAll(KEYFRAMES))
    if (moverOffsets(body, movers).some((offset) => !(offset >= 100))) names.add(name);
  return names;
}

/**
 * The animation a rule's body runs: the value of its last `animation` or `animation-name`, since
 * the later declaration wins and the shorthand sets the name too, unless an earlier one is
 * `!important`. Reading the first let a later `animation-name: out` close glass by its opacity,
 * and a flattened body joins the declarations on both sides of a nested rule; a later
 * `--menu-animation: none` hid the closing that ran (Bora, pli_cb5beead).
 */
function animationOf(body) {
  const values = [...body.matchAll(/(?<![\w-])animation(?:-name)?\s*:\s*([^;]+)/gu)].map(
    ([, value]) => value.trim(),
  );
  const important = values.filter((value) => /!\s*important$/iu.test(value));
  return (important.length > 0 ? important : values).at(-1)?.replace(/\s*!\s*important$/iu, "");
}

/**
 * An element with a backdrop blur never fades in (ADE craft rules, 14): WebKit draws no backdrop
 * blur on an element whose opacity animates, so its glass would show unblurred and then snap. It
 * opens by its glass instead, its tint, its blur's radius, and its shadow rising from nothing
 * (`lervo-glass-open`), and fades its content. An element that wears the shared glass (`worn`) has
 * its blur in that glass's stylesheet, not here, and fades it all the same.
 */
function blurFadeViolations(source, file, movers, worn) {
  const fadeIns = fadeInKeyframes(source, movers);
  const violations = [];
  for (const [, selector, body] of source.matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)) {
    if (!BLURS.test(body) && !subjectClasses(selector).some((name) => worn.has(name))) continue;
    const names = animationOf(body)?.match(/[\w-]+/gu) ?? [];
    if (names.some((name) => fadeIns.has(name)))
      violations.push(`${file}: ${selector.trim()} fades in an element with a backdrop blur`);
  }
  return violations;
}

/**
 * Keyframes that end faded out: the shared leaving, and keyframes that set an opacity at their end.
 * A stop this cannot read counts as the end, so it fails rather than passes, as for a fade in.
 */
function fadeOutKeyframes(source, movers) {
  const names = new Set(["lervo-leave"]);
  for (const [, name, body] of source.matchAll(KEYFRAMES))
    if (moverOffsets(body, movers).some((offset) => !(offset < 100))) names.add(name);
  return names;
}

/**
 * A glass surface that closes or leaves keeps its glass to its last frame (ADE motion, principle
 * 13; craft rules, 14): WebKit draws no backdrop blur on an element whose opacity animates, so a
 * surface faded out by its opacity drops its blur in its first frame. It leaves by
 * `lervo-glass-close` instead, while what it holds fades. On 2026-12-04 menus and sheets still sank
 * by their opacity.
 */
function glassClosingViolations(source, file, movers, worn) {
  const glass = new Set(worn);
  for (const [, selector, body] of source.matchAll(/([^{}@;]+)\{([^{}]*)\}/gu))
    if (BLURS.test(body)) for (const name of subjectClasses(selector)) glass.add(name);
  const fadeOuts = fadeOutKeyframes(source, movers);
  const violations = [];
  for (const [, selector, body] of source.matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)) {
    for (const part of splitOutside(selector, /,/u)) {
      if (!CLOSING.test(part)) continue;
      if (!classesOf(subjectOf(part)).some((name) => glass.has(name))) continue;
      const names = animationOf(body)?.match(/[\w-]+/gu) ?? [];
      if (names.some((name) => fadeOuts.has(name)))
        violations.push(`${file}: ${part} closes a glass surface by its opacity`);
    }
  }
  return violations;
}

/**
 * The classes of the elements a selector list styles: each selector's last compound, read outside
 * brackets, parentheses, and quotes. Splitting at every comma and space let `[data-closing="x y"]`,
 * `[data-closing="x,y"]`, and `:is(.a, .b)[data-closing]` close a glass unseen (Orin, pli_cb33fefb).
 */
const subjectClasses = (selector) =>
  splitOutside(selector, /,/u).flatMap((part) => classesOf(subjectOf(part)));

/** The surfaces of a stylesheet that are glass: a rule that tints them and blurs their backdrop. */
function glassSurfaces(source) {
  const surfaces = new Set();
  for (const [, selector, body] of source.matchAll(/([^{}@;]+)\{([^{}]*)\}/gu))
    if (
      /(?<![\w-])backdrop-filter\s*:\s*(?!none)/u.test(body) &&
      /(?<![\w-])background(?:-color)?\s*:/u.test(body)
    )
      for (const name of subjectClasses(selector)) surfaces.add(name);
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
  const names = new Set(source.match(/\blervo-[\w-]+/gu));
  for (const [closing, opening] of GLASS_PAIRS)
    if (names.has(closing) && !names.has(opening))
      violations.push(`${file}: glass closes by ${closing} but never opens by ${opening}`);
  // Glass that is a layer moves apart from its surface and its cap, so the three move together.
  const layered = [...source.matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)]
    .filter(([, selector]) => /::before/u.test(selector))
    .map(([, , body]) => animationOf(body) ?? "");
  for (const [glass, ...others] of GLASS_PARTS)
    if (layered.some((animation) => new RegExp(`\\b${glass}\\b`, "u").test(animation)))
      for (const other of others)
        if (!names.has(other))
          violations.push(`${file}: ${glass} moves without ${other}, so the surface comes apart`);
  const surfaces = glassSurfaces(source);
  for (const [, selector, body] of source.matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)) {
    const animation = animationOf(body);
    if (animation === undefined || animation === "none") continue;
    for (const part of splitOutside(selector, /,/u)) {
      if (CLOSING.test(part)) continue;
      if (!classesOf(subjectOf(part)).some((name) => surfaces.has(name))) continue;
      if (!/\blervo-glass-open\b/u.test(animation))
        violations.push(`${file}: ${part} opens a glass surface by something other than its glass`);
    }
  }
  return violations;
}

/** The motion each part of a surface that wears the shared glass opens by. */
const OPENS_BY = [
  [/::before$/u, "lervo-glass-open"],
  [/::after$/u, "lervo-cap-open"],
  [/(?:)/u, "lervo-lift-open"],
];

/**
 * A surface that wears the shared glass opens each part by its own motion: the surface by its lift,
 * its glass by its glass, and its cap by its cap. A blur keyed on the surface itself would blur only
 * what lies inside it.
 */
function wornOpeningViolations(source, file, worn) {
  const violations = [];
  for (const [, selector, body] of source.matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)) {
    const animation = animationOf(body);
    if (animation === undefined || animation === "none") continue;
    for (const part of splitOutside(selector, /,/u)) {
      if (CLOSING.test(part) || !classesOf(subjectOf(part)).some((name) => worn.has(name)))
        continue;
      const [, opening] = OPENS_BY.find(([layer]) => layer.test(part));
      if (!new RegExp(`\\b${opening}\\b`, "u").test(animation))
        violations.push(`${file}: ${part} opens floating glass by something other than ${opening}`);
    }
  }
  return violations;
}

/**
 * The violations in one stylesheet's text; `parts` are the numbers an opacity is made of, and `worn`
 * the classes it gives an element that wears the shared glass (`glassWearers`).
 */
export function motionViolations(css, file, parts = new Set(), worn = new Set()) {
  const { source, unread } = readSheet(css);
  const violations = unread.map((reason) => `${file}: cannot read the stylesheet: ${reason}`);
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
        const word = part.trim().split(/\s+/u)[0] ?? "";
        // A transition names properties, which CSS reads in any case; a custom one keeps its own.
        const name = word.startsWith("--") ? word : word.toLowerCase();
        if (name === "none" || name.length === 0) continue;
        if (!MOVING.has(name) && !parts.has(name))
          violations.push(`${file}: transition moves ${name}`);
        else if (name === "transform" && VIEW_STYLESHEET.test(file))
          violations.push(`${file}: a view turns its own transform; use DisclosureCaret`);
      }
    }
  }
  for (const [, name, body] of source.matchAll(KEYFRAMES)) {
    const glass = /(?<![\w-])backdrop-filter\s*:/u.test(body);
    if (glass && !BLUR_OWNERS.has(file))
      violations.push(
        `${file}: @keyframes ${name} keys a blur; overlays and glass open and close by the shared motion`,
      );
    for (const declaration of body.matchAll(/([a-z-]+)\s*:/gu)) {
      const animated = declaration[1];
      if (KEYFRAMED.has(animated) || parts.has(animated)) continue;
      if (glass && GLASS_CLOSING.has(animated)) continue;
      if (file === SHARED_MOTION && APART.get(name) === animated) continue;
      violations.push(`${file}: @keyframes ${name} animates ${animated}`);
    }
  }
  const movers = opacityMovers(source, parts);
  violations.push(...blurFadeViolations(source, file, movers, worn));
  violations.push(...glassClosingViolations(source, file, movers, worn));
  violations.push(...wornOpeningViolations(source, file, worn));
  violations.push(...glassOpeningViolations(source, file));
  return violations;
}

/** The classes a stylesheet draws glass on: a rule whose subject is the class blurs the backdrop. */
export function glassClasses(css) {
  const classes = new Set();
  for (const { selector, body } of rulesOf(readSheet(css).source)) {
    if (!/(?<![\w-])backdrop-filter\s*:\s*blur\(var\(/u.test(body)) continue;
    for (const name of subjectClasses(selector)) classes.add(name);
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
  for await (const path of interfaceFiles(root, /\.css$/u))
    css.set(path, await readFile(path, "utf8"));
  const parts = opacityParts([...css.values()]);
  const { sources, sourceOf } = await interfaceModules(root);
  const wearers = glassWearers(root, sources, sourceOf);
  const shared = sharedKeyframes(css.get(join(root, SHARED_MOTION)) ?? "");
  for (const [path, source] of css)
    violations.push(
      ...motionViolations(source, relative(root, path), parts, wearers.get(path)),
      ...mainThreadOpacityViolations(source, relative(root, path), parts),
      ...unlayeredBreathViolations(source, relative(root, path)),
      ...sharedKeyframeCopies(source, relative(root, path), shared),
    );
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
