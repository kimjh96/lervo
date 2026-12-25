// How glass may open and close: never by its opacity, which would drop its blur, and only as its
// closing played backwards, each part of a floating surface by its own shared motion (ADE motion,
// principle 13; ADE craft rules, 14).
import { animationOf, fadeInKeyframes, fadeOutKeyframes, opacityMovers } from "./motion-fades.mjs";
import { classesOf, splitOutside, subjectClasses, subjectOf } from "./selectors.mjs";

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
 * The violations of one stylesheet's glass; `parts` are the numbers an opacity is made of, and `worn`
 * the classes it gives an element that wears the shared glass (`glassWearers`).
 */
export function glassMotionViolations(source, file, parts, worn) {
  const movers = opacityMovers(source, parts);
  return [
    ...blurFadeViolations(source, file, movers, worn),
    ...glassClosingViolations(source, file, movers, worn),
    ...wornOpeningViolations(source, file, worn),
    ...glassOpeningViolations(source, file),
  ];
}
