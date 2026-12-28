// What each floating surface's glass is once the page has put every stylesheet together, which the
// checks that show one ask of it. `check-elevation.mjs` reads stylesheets rule by rule, so it says
// nothing when a later rule, there or in any other stylesheet, takes the reach or the cap off. The
// page's computed values are what won.
/* global CSSStyleSheet, document, getComputedStyle -- handed to the page */
import assert from "node:assert/strict";

import { REPOSITORY_ROOT } from "./interface-sources.mjs";
import { settle } from "./page-settle.mjs";
import { GLASS_KINDS } from "./shared-glass.mjs";
import { readTokensSync } from "./token-file.mjs";

const { blur, reach } = readTokensSync(REPOSITORY_ROOT, "check floating glass").glass.overlay;

/** The blur of a floating surface's glass, in px. */
const BLUR = Number.parseFloat(blur.$value);

/** How far the glass reaches past the surface on every side: to the end of its blur, in px. */
const REACH = BLUR * reach.$value;

/** The shadow each kind of glass takes for its depth. */
const SHADOWS = Object.fromEntries(
  [...GLASS_KINDS].map(([kind, { shadow }]) => [kind, `--shadow-${shadow}`]),
);

/** Every floating surface that stays, with its glass and cap as the page computes them. */
const glassOf = (page) =>
  page.evaluate((shadows) => {
    /** What `value` of `property` comes to in the page beside `surface`. */
    const computed = (surface, property, value) => {
      const probe = document.createElement("i");
      probe.style.setProperty(property, value);
      surface.parentElement.append(probe);
      const said = getComputedStyle(probe).getPropertyValue(property);
      probe.remove();
      return said;
    };
    return [...document.querySelectorAll('[data-glass]:not([data-glass="backdrop"])')]
      .filter((surface) => surface.closest("[data-leaving], [data-closing]") === null)
      .map((surface) => {
        const kind = surface.getAttribute("data-glass");
        const own = getComputedStyle(surface);
        const glass = getComputedStyle(surface, "::before");
        const cap = getComputedStyle(surface, "::after");
        const filter = glass.backdropFilter || glass.webkitBackdropFilter;
        return {
          kind,
          fill: `${own.backgroundColor} ${own.backgroundImage}`,
          fillWanted: `${computed(surface, "background-color", "transparent")} none`,
          blur: Number.parseFloat(/blur\(([\d.]+)px\)/u.exec(filter)?.[1] ?? "0"),
          sides: [glass.top, glass.right, glass.bottom, glass.left].map(Number.parseFloat),
          cut: glass.clipPath,
          corner: own.borderTopLeftRadius,
          overflow: `${own.overflowX} ${own.overflowY}`,
          cap: [cap.content, cap.backgroundColor, cap.mixBlendMode, cap.opacity].join(" "),
          capWanted: [
            '""',
            computed(surface, "background-color", "var(--color-surface-floating-cap)"),
            computed(surface, "mix-blend-mode", "var(--glass-overlay-cap-blend)"),
            "1",
          ].join(" "),
          shadow: own.boxShadow,
          shadowWanted: computed(surface, "box-shadow", `var(${shadows[kind]})`),
        };
      });
  }, SHADOWS);

/**
 * How far the glass layers alone lengthen what holds them: every box around a floating surface whose
 * content is wider or taller with the layers than without. A box that only hides its overflow still
 * scrolls, to a drag that selects past its edge or to a caret.
 */
const lengthenedByGlass = (page) =>
  page.evaluate(() => {
    const around = new Set();
    for (const surface of document.querySelectorAll('[data-glass]:not([data-glass="backdrop"])'))
      for (let box = surface.parentElement; box !== null; box = box.parentElement) around.add(box);
    const extents = () => [...around].map((box) => [box.scrollWidth, box.scrollHeight]);
    const whole = extents();
    // A sheet the script builds, which a page held to the window's policy takes too.
    const without = new CSSStyleSheet();
    without.replaceSync("[data-glass]::before { display: none !important; }");
    const own = [...document.adoptedStyleSheets];
    document.adoptedStyleSheets = [...own, without];
    const bare = extents();
    document.adoptedStyleSheets = own;
    return [...around].flatMap((box, index) => {
      const [wider, taller] = whole[index].map((extent, side) => extent - bare[index][side]);
      if (wider <= 0 && taller <= 0) return [];
      const { overflowX, overflowY } = getComputedStyle(box);
      if ([overflowX, overflowY].every((value) => ["visible", "clip"].includes(value))) return [];
      return [`${box.localName}.${box.className} by ${wider}, ${taller} px`];
    });
  });

/**
 * Asserts that `scene` shows, at rest, floating surfaces of exactly the `kinds` given, one name for
 * each surface, and that each has no fill of its own, blurs what lies behind it, takes it from the blur's reach past every
 * side, is cut back to the surface's own shape, is capped, and stands on its depth's shadow. The
 * reach lengthens nothing that scrolls.
 *
 * Glass comes by its blur, so the page settles first (`watchTimers` before it opens): read 400 ms
 * after a press on a loaded runner, a menu still coming in blurred by 3.9 of its 12 px.
 */
export async function assertGlass(page, scene, kinds) {
  await settle(page);
  const surfaces = await glassOf(page);
  assert.deepEqual(
    surfaces.map(({ kind }) => kind).sort(),
    [...kinds].sort(),
    `${scene}: not the floating surfaces it should show`,
  );
  for (const glass of surfaces) {
    const name = `${scene}: the ${glass.kind}`;
    assert.equal(glass.fill, glass.fillWanted, `${name} has a fill of its own under its glass`);
    assert.equal(glass.blur, BLUR, `${name} blurs by ${glass.blur} px, not ${BLUR} px`);
    assert.ok(
      glass.sides.every((side) => side === -REACH),
      `${name} has its glass ${glass.sides.join(", ")} px inside its edges, not ${-REACH} px`,
    );
    const cut = `inset(${REACH}px round ${glass.corner})`;
    assert.equal(glass.cut, cut, `${name} cuts its glass by ${glass.cut}, not ${cut}`);
    assert.equal(glass.overflow, "visible visible", `${name} clips or scrolls its own glass`);
    assert.equal(glass.cap, glass.capWanted, `${name} does not cap what comes through its glass`);
    assert.notEqual(glass.shadow, "none", `${name} has no shadow`);
    assert.equal(glass.shadow, glass.shadowWanted, `${name} is not on ${SHADOWS[glass.kind]}`);
  }
  assert.deepEqual(await lengthenedByGlass(page), [], `${scene}: the glass lengthens a scroller`);
}
