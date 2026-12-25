// What a floating card's glass is once the page has put every stylesheet together, which the main
// area's check and the questions check ask of the cards they show. `check-elevation.mjs` reads the
// card glass's own stylesheet rule by rule, so it says nothing when a later rule, there or in any
// other stylesheet, takes the reach off. The page's computed values are what won.
/* global document, getComputedStyle -- handed to the page */
import assert from "node:assert/strict";

import { REPOSITORY_ROOT } from "./interface-sources.mjs";
import { readTokensSync } from "./token-file.mjs";

const { blur, reach } = readTokensSync(REPOSITORY_ROOT, "check card glass").glass.overlay;

/** The blur of a floating card's glass, in px. */
const BLUR = Number.parseFloat(blur.$value);

/** How far the glass reaches past the card on every side: to the end of its blur, in px. */
const REACH = BLUR * reach.$value;

/** The glass of every floating card that stays, as the page computes it. */
const glassOfCards = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-glass="card"]')]
      .filter((card) => card.closest("[data-leaving]") === null)
      .map((card) => {
        const glass = getComputedStyle(card, "::before");
        const filter = glass.backdropFilter || glass.webkitBackdropFilter;
        return {
          blur: Number.parseFloat(/blur\(([\d.]+)px\)/u.exec(filter)?.[1] ?? "0"),
          sides: [glass.top, glass.right, glass.bottom, glass.left].map(Number.parseFloat),
          cut: glass.clipPath,
          corner: getComputedStyle(card).borderTopLeftRadius,
        };
      }),
  );

/**
 * Asserts that the `count` floating cards `scene` shows at rest each blur what lies behind them,
 * take it from the blur's reach past every side, and are cut back to the card's own shape.
 */
export async function assertCardGlass(page, scene, count) {
  const cards = await glassOfCards(page);
  assert.equal(cards.length, count, `${scene}: ${cards.length} floating cards show, not ${count}`);
  for (const [index, glass] of cards.entries()) {
    const card = `${scene}: floating card ${index + 1} of ${count}`;
    assert.equal(glass.blur, BLUR, `${card} blurs by ${glass.blur} px, not ${BLUR} px`);
    assert.ok(
      glass.sides.every((side) => side === -REACH),
      `${card} has its glass ${glass.sides.join(", ")} px inside its edges, not ${-REACH} px`,
    );
    const cut = `inset(${REACH}px round ${glass.corner})`;
    assert.equal(glass.cut, cut, `${card} cuts its glass by ${glass.cut}, not ${cut}`);
  }
}
