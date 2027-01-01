// The room the question card takes above the reply card, which `check-live-end.mjs` runs (ADE motion,
// principle 13). The list gave the card its whole room in one frame, so a question carried every row
// in view up by 227 px at once (pli_f4ffcbf7). The room opens and closes with the card instead. Its
// move is held at set times, so a slow runner reads what a fast one does.
/* global document, getComputedStyle, MutationObserver, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** How many messages the conversation holds: past the view. */
const LONG = 60;
/** What the page takes to open the conversation, and the longest it is waited for to move, in ms. */
const OPENED_MS = 1_200;
const GIVEN_UP_MS = 5_000;
/** How far above its end the reader stands who reads on. */
const AWAY_PX = 300;
/** How far a thing may stand from its place, in px: the dock's room is counted in whole ones. */
const SAME_PX = 1;
/** How much narrower than its place the card may be: rows pass behind it, so they would show. */
const WIDE_PX = 0.5;
/** Halfway through the move, the room is neither shut nor whole. */
const HALFWAY = 0.5;
const PART_WAY = { least: 0.2, most: 0.8 };

/** Opens a conversation, which the reader leaves by `away` px. */
const opened = (page, theme, away) =>
  page.evaluate(
    async ([mode, count, ms, up]) => {
      globalThis.__mainArea.changeToTold("asked", mode, count);
      await new Promise((done) => setTimeout(done, ms));
      if (up > 0) document.querySelector('main [role="log"]').scrollTop -= up;
      await new Promise((done) => setTimeout(done, ms));
    },
    [theme, LONG, OPENED_MS, away],
  );

/**
 * Tells the conversation `told`, holds the moves it begins at `heldAt` of their time, and reads where a row in view
 * and the conversation's last stand before it, then, and once the moves are over. Without `heldAt`
 * it reads the first frame that holds the card instead.
 */
const across = (page, told, nth, heldAt) =>
  page.evaluate(
    async ([thing, count, at, held, patience]) => {
      const frame = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
      const log = document.querySelector('main [role="log"]');
      const room = () => document.querySelector("main [data-docked]");
      const top = (element) => element.getBoundingClientRect().top;
      const row = [...log.querySelectorAll("[data-index]")].find((each) => top(each) > top(log));
      const dock = [...document.querySelectorAll("textarea")].at(-1).closest("[data-glass]");
      const read = () => {
        const last = [...log.querySelectorAll("[data-index]")].at(-1).getBoundingClientRect();
        const place = room();
        const card = place?.querySelector("section")?.getBoundingClientRect();
        return {
          row: top(row),
          room: place?.getBoundingClientRect().height ?? 0,
          card: card?.height ?? 0,
          narrower: place === null ? 0 : place.getBoundingClientRect().width - (card?.width ?? 0),
          gap: (place === null ? top(dock) : place.getBoundingClientRect().top) - last.bottom,
          clips: place !== null && getComputedStyle(place).overflowY !== "visible",
        };
      };
      const before = read();
      globalThis.__mainArea.tell("asked", count, thing, at);
      const start = performance.now();
      const moves = () => room()?.getAnimations() ?? [];
      while (held === null ? read().card === before.card : moves().length === 0) {
        if (performance.now() - start > patience) return { before, moved: false };
        await frame();
      }
      const running = held === null ? [] : document.getAnimations();
      for (const each of running) {
        each.pause();
        each.currentTime = held * each.effect.getComputedTiming().endTime;
      }
      await frame();
      await frame();
      const during = read();
      for (const each of running) each.play();
      await Promise.all(running.map((each) => each.finished.catch(() => undefined)));
      await frame();
      await frame();
      return { before, during, after: read(), moved: true };
    },
    [told, LONG, nth, heldAt, GIVEN_UP_MS],
  );

/** The layer that leaves as the whole card goes, and as the next question takes its place in it. */
const CARD = "[data-layer]";
const ASKED = "[data-layer] [data-layer]";

/**
 * Tells the conversation `told` and reads the card's room right after the commit that stops showing
 * the layer at `leaves`, before a frame can come between, and once all is still.
 */
const atCommit = (page, told, nth, leaves) =>
  page.evaluate(
    async ([thing, count, at, layer, patience, still]) => {
      const room = () => document.querySelector("main [data-docked]");
      const height = () => room()?.getBoundingClientRect().height ?? 0;
      const shown = room()?.querySelector(layer);
      const gone = () => !shown.isConnected || getComputedStyle(shown).visibility === "hidden";
      const committed = new Promise((done) => {
        const observer = new MutationObserver(() => {
          if (!gone()) return;
          observer.disconnect();
          done(height());
        });
        observer.observe(document.querySelector("main"), {
          attributes: true,
          childList: true,
          subtree: true,
        });
        setTimeout(() => done(null), patience);
      });
      globalThis.__mainArea.tell("asked", count, thing, at);
      const then = await committed;
      await new Promise((done) => setTimeout(done, still));
      return { committed: then, after: height() };
    },
    [told, LONG, nth, leaves, GIVEN_UP_MS, OPENED_MS],
  );

/** The room stands part of the way, the card whole over it, and the conversation's end on it. */
function assertPartWay({ before, during, moved }, whole, scene) {
  assert.ok(moved, `${scene}: the card's room never moved`);
  const part = during.room / whole;
  assert.ok(
    part > PART_WAY.least && part < PART_WAY.most,
    `${scene}: halfway, the room was ${during.room.toFixed(1)} of ${whole.toFixed(1)} px`,
  );
  assert.ok(!during.clips, `${scene}: the room clips the card`);
  assert.ok(
    during.card > whole * PART_WAY.most,
    `${scene}: the card was ${during.card.toFixed(1)} px tall`,
  );
  assert.ok(
    Math.abs(during.narrower) < WIDE_PX,
    `${scene}: the card was ${during.narrower.toFixed(1)} px narrower than its place`,
  );
  assert.ok(
    Math.abs(during.gap - before.gap) <= SAME_PX,
    `${scene}: the last row stood ${during.gap.toFixed(1)} px over the dock, not ${before.gap.toFixed(1)}`,
  );
}

export const questionRoomChecks = (theme) => [
  [
    `a question's card opens its room as it comes and closes it as it goes, in ${theme}`,
    async (page) => {
      await opened(page, theme, 0);
      const comes = await across(page, "question", 1, HALFWAY);
      assertPartWay(comes, comes.after?.room ?? 0, `a question comes, ${theme}`);
      const goes = await across(page, "row", 2, HALFWAY);
      assertPartWay(goes, comes.after.room, `a question goes, ${theme}`);
      assert.equal(goes.after.room, 0, `${theme}: the room stayed after the card`);
    },
  ],
  [
    `a question moves no row of a reader above the end, in ${theme}`,
    async (page) => {
      await opened(page, theme, AWAY_PX);
      const { before, during, after, moved } = await across(page, "question", 1, HALFWAY);
      assert.ok(moved, `${theme}: the card never came`);
      assert.deepEqual([during.row, after.row], [before.row, before.row], `${theme}: a row moved`);
    },
  ],
  [
    `a question's card has its room at once under reduced motion, in ${theme}`,
    async (page) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await opened(page, theme, 0);
      const { during, after, moved } = await across(page, "question", 1, null);
      assert.ok(moved, `${theme}: the card never came`);
      assert.ok(during.room > 0, `${theme}: the card came without room`);
      assert.deepEqual([during.row, during.room], [after.row, after.room], `${theme}: it moved on`);
    },
  ],
  [
    `a question's card gives its room back as it goes under reduced motion, in ${theme}`,
    async (page) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await opened(page, theme, 0);
      const first = await across(page, "question", 1, null);
      assert.ok(first.moved, `${theme}: the card never came`);
      const next = await atCommit(page, "question", 2, ASKED);
      assert.ok(next.after > 0, `${theme}: the next card never came`);
      assert.equal(next.committed, next.after, `${theme}: the next card's room came later`);
      const goes = await atCommit(page, "row", 3, CARD);
      assert.deepEqual(goes, { committed: 0, after: 0 }, `${theme}: the room outstayed the card`);
    },
  ],
];
