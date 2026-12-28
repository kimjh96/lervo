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
import { KEYFRAMES } from "./motion-fades.mjs";
import { glassMotionViolations } from "./motion-glass.mjs";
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
import { subjectClasses } from "./selectors.mjs";
import { glassWearers } from "./shared-glass.mjs";
import { readSheet } from "./stylesheet-read.mjs";

const MOVING = new Set([
  "opacity",
  "transform",
  "background-color",
  "border-color",
  "color",
  // Scroll edges fade a list's rows or a wide block's words with a mask, which needs no color on glass;
  // an edge's fade opens and closes by its mask length over `change` (ADE motion, "Scroll edges").
  // It repaints only that mask, and only when an edge starts or stops hiding something.
  "--scroll-edge-top",
  "--scroll-edge-bottom",
  "--scroll-edge-left",
  "--scroll-edge-right",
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
        // A mask that stays until its edges have closed switches once and moves nothing itself.
        if (name === "mask-image" && /\bstep-end allow-discrete$/u.test(part.trim())) continue;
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
  violations.push(...glassMotionViolations(source, file, parts, worn));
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
