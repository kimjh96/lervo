// The check that a view that left the main area leaves memory too (ADE motion, "Coming and going").
// WebKit keeps an ended motion that script has read, with its element's whole tree, so each change of
// conversation kept the old view and its leaving copy: an installed window held 102 reply fields of
// which it drew one (pli_2e6bc861). The page changes conversation again and again, and after a
// collection no motion of an element that left the page may still exist. The motions are counted,
// not the elements: WebKit may drop what script sees of an element while the motion still holds it.
/* global document, MutationObserver -- handed to the page */
import assert from "node:assert/strict";

/** Changes of conversation: enough that views kept one by one stand out. */
const CHANGES = 6;

/** Follows every motion the page starts, without keeping it. */
const follow = (page) =>
  page.evaluate(() => {
    const seen = [];
    const followed = new WeakSet();
    const look = () => {
      for (const motion of document.getAnimations()) {
        if (followed.has(motion)) continue;
        followed.add(motion);
        seen.push(new WeakRef(motion));
      }
    };
    new MutationObserver(look).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
    });
    /** How many motions the page started, and what still exists of those whose element left. */
    globalThis.__motions = () => ({
      seen: seen.length,
      left: seen
        .map((motion) => motion.deref())
        .filter((motion) => motion?.effect?.target?.isConnected === false)
        .map((motion) => motion.animationName ?? motion.transitionProperty ?? "script"),
    });
  });

/** The check, over a function that shows a conversation of a number of messages and settles. */
export const leftViewChecks = (theme, show) => [
  [
    `a conversation that left the main area leaves memory, in ${theme}`,
    async (page) => {
      await follow(page);
      for (let change = 0; change < CHANGES; change += 1) await show(page, 40 + (change % 2));
      await page.requestGC();
      const { seen, left } = await page.evaluate(() => globalThis.__motions());
      // Each change starts motions, or nothing was followed and the count proves nothing.
      assert.ok(seen > CHANGES, `${theme}: only ${seen} motions were followed`);
      assert.deepEqual(left, [], `${theme}: ${left.length} of ${seen} motions keep a left element`);
    },
  ],
];
