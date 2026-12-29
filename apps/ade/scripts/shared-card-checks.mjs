// The check that the reply card stays one glass as the conversation changes in the app's own pane
// (ADE motion, "Changing views"; `check-main-area.mjs` runs it). The new conversation's rows land
// after its view shows. Its pane once took the session of the conversation left for its own, so the
// view mounted again as they landed, and a new card opened its glass from nothing: slowed frames of
// ADE 0.27.32 showed the words of the reply card on no card at all (pli_61fd1d99). `check-views.mjs`
// changes between views whose content is there at once, which cannot show this.
// The card also keeps its height, so the rows rest where they land. A row that landed while the view
// still rose from 0.98 had the field measured at that scale, 45.08 px of 46, and the field then moved
// to its own height, which lifted the rows by 1 px (Orin, pli_3802d98e).
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { settle } from "./page-settle.mjs";

/** When the rows land after the change: in its first frames, midway, and after it has ended. */
const LANDS_MS = [0, 16, 80, 400];
/** Past a change of views and an opening of glass that starts as late as the rows land. */
const FOLLOWED_MS = 900;
/** The fill of a card whose glass is not open; the page draws glass opaque, so it has no blur. */
const NO_FILL = "rgba(0, 0, 0, 0)";

/**
 * Changes to a conversation of `messages` messages, whose number also names its view and its session,
 * lands its rows after `lands` ms, and reads its card in each frame.
 */
const followCard = (page, theme, messages, lands) =>
  page.evaluate(
    ([mode, count, landsMs, followedMs]) =>
      new Promise((done) => {
        const frames = [];
        let first = null;
        let landed = false;
        const { change, deliver } = globalThis.__mainArea;
        const start = performance.now();
        change(`conversation ${count}`, mode);
        const look = () => {
          const at = performance.now() - start;
          const card = [...document.querySelectorAll('main [data-glass="card"]')].find(
            (element) => element.closest("[data-leaving]") === null,
          );
          first ??= card;
          const glass = card === undefined ? null : getComputedStyle(card, "::before");
          frames.push({
            at: Math.round(at),
            landed,
            same: card !== undefined && card === first,
            fill: glass?.backgroundColor ?? null,
            // As laid out, without the scale the card is drawn at.
            height: card === undefined ? null : getComputedStyle(card).height,
            length: card?.closest("main").querySelector(':not([data-leaving] *)[role="log"]')
              ?.scrollHeight,
            moves: card
              ?.getAnimations({ subtree: true })
              .filter((motion) => motion.effect.pseudoElement !== null).length,
          });
          if (at >= followedMs) return done(frames);
          if (!landed && at >= landsMs) {
            deliver(count);
            landed = true;
          }
          requestAnimationFrame(look);
        };
        look();
      }),
    [theme, messages, lands, FOLLOWED_MS],
  );

export const sharedCardChecks = (theme) =>
  LANDS_MS.map((lands) => [
    `the reply card stays one glass as the conversation changes, its rows ${lands} ms later, in ${theme}`,
    async (page) => {
      await followCard(page, theme, 40, 0);
      await settle(page);
      const rest = (await followCard(page, theme, 41, lands)).at(-1).fill;
      await settle(page);
      assert.ok(rest !== null && rest !== NO_FILL, `${theme}: the card at rest shows no fill`);
      const frames = await followCard(page, theme, 42, lands);
      assert.ok(
        frames.some((frame) => frame.landed) && !frames[0].landed,
        `${theme}: the rows never landed after the change`,
      );
      const { height } = frames.at(-1);
      for (const frame of frames) {
        const { at, same, fill, moves } = frame;
        assert.ok(same, `${theme}: at ${at} ms the card is not the one that showed first`);
        assert.equal(fill, rest, `${theme}: at ${at} ms the card's glass is filled with ${fill}`);
        assert.equal(moves, 0, `${theme}: at ${at} ms ${moves} motions move the card's glass`);
        assert.equal(frame.height, height, `${theme}: at ${at} ms the card's height moves`);
      }
      // The list's length changes once more after the rows land, when those above the view are
      // measured instead of estimated.
      const lengths = new Set(frames.filter((frame) => frame.landed).map((frame) => frame.length));
      assert.ok(
        lengths.size <= 2,
        `${theme}: the list's length moves through ${[...lengths].join(", ")} px`,
      );
    },
  ]);
