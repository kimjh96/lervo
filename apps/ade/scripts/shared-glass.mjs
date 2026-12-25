// The one material of a floating surface, read from its own stylesheet (ADE craft rules, 1; ADE design
// system, "Elevation and material"). Each kind of surface is a box with its depth's shadow and no
// glass or fill of its own, since a browser gives a button a grey one that hid all behind it, a glass layer under what it holds that reaches past its edge, and a cap over that
// layer. On the surface's own box, WebKit stretches the row at the edge inward as it blurs, so text
// the edge crossed smeared into the surface (pli_e26182a6, pli_55cead45); without the cap, a bright
// image behind a surface took its words under 4.5:1 (pli_55cead45).
import { join } from "node:path";

import { declarations, declares, valuesOf } from "./declarations.mjs";
import { openingTags, rulesOf, stylesheetsOf } from "./jsx-controls.mjs";
import { splitOutside } from "./selectors.mjs";
import { subjects } from "./styled-elements.mjs";

/** The stylesheet every floating surface wears. */
export const SHARED_GLASS = "packages/ui/src/glass/glass.module.css";

/** Each kind of floating surface: the shadow of its depth and the fill of its glass. */
export const GLASS_KINDS = new Map([
  ["card", { shadow: "floating-card", fill: "floating-card" }],
  ["pill", { shadow: "menu", fill: "floating" }],
  ["menu", { shadow: "menu", fill: "floating" }],
  ["window", { shadow: "window", fill: "floating" }],
]);

/** The properties that set a surface's fill. */
const FILL = ["background", "background-color"];

/** The blur of floating glass. */
const BLUR = /^blur\(var\(--glass-overlay-blur\)\)/u;

/** How far floating glass reaches past the surface: to the end of its blur. */
const REACH = "calc(var(--glass-overlay-blur) * var(--glass-overlay-reach))";

/** The declaration of a property that holds, the last one, or nothing. */
const held = (body, properties) =>
  declarations(body)
    .filter(([name]) => properties.includes(name))
    .at(-1)?.[1] ?? "";

/**
 * Whether a layer takes what lies behind from past the surface's edge and is cut back to the
 * surface: it hangs out by the blur's reach on every side and clips by the same. The reach may stand
 * in a custom property of the layer.
 */
function reachesPastEdge(body) {
  const own = new Map(declarations(body).filter(([name]) => name.startsWith("--")));
  const read = (property) =>
    held(body, [property]).replaceAll(/var\((--[\w-]+)\)/gu, (use, name) => own.get(name) ?? use);
  return (
    read("inset") === `calc(${REACH} * -1)` && read("clip-path").startsWith(`inset(${REACH} round `)
  );
}

/**
 * Everything the stylesheet declares for one kind's element or one of its layers at rest, in its
 * order, so a later rule wins as it does on the page.
 */
const bodyOf = (sheet, kind, layer) =>
  sheet
    .filter(({ selector }) => subjects(selector).some(({ part }) => part === `.${kind}${layer}`))
    .map(({ body }) => body)
    .join(";");

/** What one kind of surface lacks. */
function kindViolations(sheet, kind, { shadow, fill }) {
  const surface = bodyOf(sheet, kind, "");
  const glass = bodyOf(sheet, kind, "::before");
  const cap = bodyOf(sheet, kind, "::after");
  const lacks = [];
  if (held(surface, ["box-shadow"]) !== `var(--shadow-${shadow})`)
    lacks.push(`.${kind} floats without its depth's shadow, --shadow-${shadow}`);
  if (declares(surface, "backdrop-filter", /^(?!none\b)/u))
    lacks.push(`.${kind} draws glass on its own box, which smears what its edge crosses`);
  if (held(surface, FILL) !== "none")
    lacks.push(`.${kind} does not take its own fill away, which would lie behind its glass`);
  if (held(glass, FILL) !== `var(--color-surface-${fill})`)
    lacks.push(`.${kind}::before is not on --color-surface-${fill}`);
  if (!BLUR.test(held(glass, ["backdrop-filter"])))
    lacks.push(`.${kind}::before is glass without glass.overlay.blur behind it`);
  if (!reachesPastEdge(glass))
    lacks.push(
      `.${kind}::before blurs only what lies inside the surface; its glass reaches past the edge by glass.overlay.reach`,
    );
  if (
    held(cap, FILL) !== "var(--color-surface-floating-cap)" ||
    held(cap, ["mix-blend-mode"]) !== "var(--glass-overlay-cap-blend)" ||
    held(cap, ["inset"]) !== "0"
  )
    lacks.push(`.${kind}::after does not cap what comes through the glass`);
  return lacks;
}

/** The violations of the shared glass's own stylesheet. */
export function sharedGlassViolations(css) {
  const sheet = rulesOf(css);
  const violations = [...GLASS_KINDS].flatMap(([kind, parts]) =>
    kindViolations(sheet, kind, parts),
  );
  const known = new Set(GLASS_KINDS.keys());
  for (const { selector } of sheet)
    for (const { part, classes } of subjects(selector))
      if (classes.some((name) => !known.has(name)))
        violations.push(`${part} is a kind of glass the elevation check does not know`);
  return violations.map((violation) => `${SHARED_GLASS}: ${violation}`);
}

/** Whether a rule makes floating glass: its blur, its fill, or its cap as they are. */
const drawsGlass = (body) =>
  declares(body, "backdrop-filter", BLUR) ||
  declares(body, FILL, /^var\(--color-surface-floating(?:-card|-cap)?\)$/u);

/** The violations of a stylesheet other than the shared glass's that makes the material itself. */
export const glassCopyViolations = (css, file) =>
  rulesOf(css)
    .filter(({ body }) => drawsGlass(body))
    .map(
      ({ selector }) => `${file}: ${selector} draws floating glass itself; wear the shared glass`,
    );

/** The fill of a kind's glass, as a state mixes it. */
const GLASS_FILL = /var\(--color-surface-floating(?:-card)?\)/gu;

/** The fill of the cap over it. */
const CAP_FILL = "var(--color-surface-floating-cap)";

/**
 * The states that tint one layer of the glass and not the other. The cap holds what comes through
 * the glass to its own tone, so a tint on the glass alone all but vanishes: the input card's while
 * files were dragged over it, and the floating button's press over a bright image (pli_55cead45).
 */
export function halfTintViolations(css, file) {
  const fills = new Map();
  // A copy of the material as it is is `glassCopyViolations`' to name.
  for (const { selector, body } of rulesOf(css).filter((rule) => !drawsGlass(rule.body))) {
    const fill = held(body, FILL).replaceAll(/\s+/gu, "");
    if (fill !== "") for (const part of splitOutside(selector, /,/u)) fills.set(part.trim(), fill);
  }
  const lacks = [];
  for (const [part, fill] of fills) {
    const [, element, layer] = /^(.*)::(before|after)$/su.exec(part) ?? [];
    if (layer === "before" && fill.search(GLASS_FILL) !== -1) {
      if (fills.get(`${element}::after`) !== fill.replaceAll(GLASS_FILL, CAP_FILL))
        lacks.push(`${part} tints the glass, but ${element}::after does not tint its cap the same`);
    } else if (layer === "after" && fill.includes(CAP_FILL) && !fills.has(`${element}::before`))
      lacks.push(`${part} tints the cap, but ${element}::before does not tint its glass`);
  }
  return lacks.map((lack) => `${file}: ${lack}`);
}

/** The glass a wearer's stylesheet would break: a scroller holds the reaching layer as content. */
export const scrollsItsGlass = (body) =>
  ["overflow", "overflow-x", "overflow-y"].some((property) =>
    valuesOf(body, property).some((value) => value !== "visible"),
  );

/**
 * The classes each stylesheet gives an element that wears the shared glass, by the stylesheet's
 * path: every class beside one of the shared glass's on a component's element.
 */
export function glassWearers(root, sources, sourceOf) {
  const glass = join(root, SHARED_GLASS);
  const wearers = new Map();
  for (const [path, source] of sources) {
    const sheets = stylesheetsOf(source, path, sourceOf);
    for (const [, attributes] of openingTags(source, "[A-Za-z][\\w.]*")) {
      const used = [...attributes.matchAll(/\b(\w+)\.(\w+)/gu)]
        .map(([, reader, name]) => [sheets.get(reader), name])
        .filter(([sheet]) => sheet !== undefined);
      if (!used.some(([sheet]) => sheet === glass)) continue;
      for (const [sheet, name] of used)
        if (sheet !== glass) wearers.set(sheet, (wearers.get(sheet) ?? new Set()).add(name));
    }
  }
  return wearers;
}
