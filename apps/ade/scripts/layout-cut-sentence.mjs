// How the status line's sentence stands in a room too narrow for it (ADE rooms, "The working line";
// ADE motion, "Waiting"): it ends in one whole ellipsis in the color of the words it cuts, and the
// highlight neither covers it nor widens the box it stands in. `layout-working-line.mjs` runs these.
/* global document, getComputedStyle -- handed to the page */
import assert from "node:assert/strict";

/**
 * Whether every word of the sentence sits in a box that ends what overflows it in an ellipsis:
 * the nearest box around each text that lays out as a block clips it and draws "…". A fading layer
 * that lays out as its own inline box would cut the words mid-word instead. Whether the words
 * overflow is the line's own rule, `fitsIn`: a part of a pixel past the room is no cut.
 */
const sentenceEllipsis = (page, ROW) =>
  page.evaluate((selector) => {
    const row = document.querySelector(selector);
    const sentence = [...row.querySelectorAll('[class*="sentence"]')].find(
      (part) => part.closest('[aria-hidden="true"]') === null,
    );
    if (sentence === undefined) return { overflows: false, ellipsis: true };
    const walker = document.createTreeWalker(sentence, globalThis.NodeFilter.SHOW_TEXT);
    let ellipsis = true;
    for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
      if (text.textContent.trim() === "") continue;
      let box = text.parentElement;
      while (box !== sentence && getComputedStyle(box).display.startsWith("inline"))
        box = box.parentElement;
      const style = getComputedStyle(box);
      if (style.textOverflow !== "ellipsis" || style.overflowX !== "hidden") ellipsis = false;
    }
    const room = sentence.getBoundingClientRect();
    const end = sentence.lastElementChild.getBoundingClientRect().right;
    return { overflows: !globalThis.__layout.fitsIn(end - room.left, room.width), ellipsis };
  }, ROW);

/** The picture of the row's room, which holds the sentence and not the breathing dot. */
const picture = (page, ROW) => page.locator(`${ROW} [class*="room"]`).first().screenshot();

/** How far along its way the light stands as its box is laid out: near the end, past its words. */
const LATE = 0.9;

/**
 * The checks, by name, on the page `layout-working-line.mjs` drives: `resize`, `show`, `words`, and
 * `settle` are its steps, `ROW` finds the line, and `SETTLE_MS` is how long a change takes.
 */
export function cutSentenceChecks({ resize, show, words, settle, ROW, SETTLE_MS }) {
  const checks = {};

  checks["the sentence ends in an ellipsis where even its shortest form does not fit"] = async (
    page,
  ) => {
    let overflowed = 0;
    for (let width = 220; width >= 100; width -= 20) {
      await resize(page, width);
      await show(page, { agents: 0 });
      await show(page, { agents: 3, background: 3, command: "A long command" });
      await words(page);
      const { overflows, ellipsis } = await sentenceEllipsis(page, ROW);
      if (!overflows) continue;
      overflowed += 1;
      assert.ok(ellipsis, `at ${width} px the words are cut without an ellipsis`);
    }
    assert.ok(overflowed > 0, "no width made the sentence overflow");
  };

  /**
   * The sweep's window is three times as wide as its words and reaches as far past their end as they
   * are wide, and a list that scrolls grew sideways by it (Bora, 2026-12-29). The sentence is such a
   * box: it clips, so its content's width is its own. Only a room narrower than that reach shows it.
   */
  checks["the sweep adds no width to the box it stands in"] = async (page) => {
    let past = 0;
    for (const width of [120, 140, 160, 180, 200]) {
      await resize(page, width);
      await show(page, { agents: 0 });
      await show(page, { agents: 1 });
      await words(page);
      const seen = await page.evaluate(
        ([selector, late]) => {
          const swept = [...document.querySelectorAll(`${selector} [class*="unlit"]`)].find(
            (part) => part.closest('[class*="measure"]') === null,
          );
          const sentence = swept?.closest('[class*="sentence"]');
          if (sentence === undefined) return null;
          // A moving window counts where it stands as the page is laid out, so the light stands near
          // its end and its box is laid out anew.
          for (const motion of swept.parentElement.getAnimations({ subtree: true })) {
            motion.pause();
            motion.currentTime = motion.effect.getComputedTiming().duration * late;
          }
          const light = swept.parentElement.parentElement;
          light.style.insetBlockEnd = "1px";
          return {
            reach: (swept.offsetWidth * 2) / 3,
            content: sentence.scrollWidth,
            room: sentence.clientWidth,
          };
        },
        [ROW, LATE],
      );
      if (seen === null || seen.reach <= seen.room) continue;
      past += 1;
      assert.ok(seen.content <= seen.room, `at ${width} px ${seen.content} px in ${seen.room} px`);
    }
    assert.ok(past > 0, "no width was narrower than the sweep's reach");
  };

  /**
   * Words cut short end in one whole ellipsis with nothing drawn over it. The sweep once drew the
   * whole words over it while every style said "ellipsis" (Mira, 2026-12-29), so this reads the
   * picture: at any moment of the sweep it is the one under reduced motion, which draws plain words.
   */
  checks["words cut short look like plain words, their ellipsis whole"] = async (page) => {
    let cut = 0;
    for (const width of [220, 160, 120]) {
      await resize(page, width);
      await show(page, { agents: 0 });
      await show(page, { agents: 3, background: 3, command: "A long command" });
      await words(page);
      if (!(await sentenceEllipsis(page, ROW)).overflows) continue;
      cut += 1;
      const drawn = [await picture(page, ROW)];
      await page.waitForTimeout(SETTLE_MS / 4);
      drawn.push(await picture(page, ROW));
      await page.emulateMedia({ reducedMotion: "reduce" });
      await settle(page);
      const plain = await picture(page, ROW);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      for (const each of drawn)
        assert.ok(each.equals(plain), `at ${width} px something is drawn over the cut words`);
    }
    assert.ok(cut > 0, "no width cut the words short");
  };

  /**
   * The browser draws an ellipsis in the color of the box that cuts, not of the words it cuts, so it
   * stood darker than quiet words (Mira, 2026-12-29). A sentence can hold the owner's turn beside
   * work, so the color is that of the clause at the room's end, by the line's own rule: words a part
   * of a pixel past the room still sweep, and a check that called them cut failed on CI's fonts.
   */
  checks["the ellipsis has the color of the words it cuts"] = async (page) => {
    const seen = new Set();
    for (const waiting of [0, 1])
      for (const width of [260, 180, 100]) {
        await resize(page, width);
        await show(page, { agents: 0 });
        await show(page, { agents: 3, waiting });
        await words(page);
        const colors = await page.evaluate((selector) => {
          const sentence = [...document.querySelectorAll(`${selector} [class*="sentence"]`)].find(
            (part) => part.closest('[aria-hidden="true"]') === null,
          );
          const room = sentence.getBoundingClientRect();
          const past = (part) => part.getBoundingClientRect().right - room.right;
          const clause = [...sentence.children].find(
            (part) => !globalThis.__layout.fitsIn(room.width + past(part), room.width),
          );
          if (clause === undefined) return null;
          const cut = clause.querySelector("[data-words]").firstElementChild;
          return {
            ellipsis: getComputedStyle(sentence).color,
            words: getComputedStyle(cut).color,
            past: past(clause).toFixed(2),
          };
        }, ROW);
        if (colors === null) continue;
        seen.add(colors.words);
        assert.equal(
          colors.ellipsis,
          colors.words,
          `${waiting} waiting, at ${width} px, cut ${colors.past} px past the room`,
        );
      }
    assert.equal(seen.size, 2, "both quiet words and the owner's turn were cut");
  };

  return checks;
}
