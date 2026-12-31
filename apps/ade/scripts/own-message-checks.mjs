// The person's own message as the session's copy of it comes after a line of a later time, on the main
// area harness (Lervo ADE rooms, "The person's own message"). The message keeps its row, at the end and
// with the reader above it, and no row in view moves. Sorted by its time instead, it went up over that
// line in one frame at the end, and above the end its row left after 30 s (pli_c43b67e2, pli_960b73cd).
// With the copy more than 30 s away the message left the conversation until it came (pli_6f89f452).
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { ROWS } from "./live-end-arrivals.mjs";
import { settle } from "./page-settle.mjs";

/** The places of the message, of the other agent's line, and of the answer, past every item shown. */
const SENT_AT = 100;
const LATER_AT = 110;
const ANSWERED_AT = 105;
/** How long the rows are followed after the copy came, in ms: past every entrance. */
const FOLLOWED_MS = 400;
/** Where the reader stands as the copy comes, in px above the end. */
const STANDS = { "at the end": 0, "40 px above the end": 40 };

/**
 * Calls `call` of the page with `at` and follows the rows in view in each frame. Answers the furthest
 * any of them moved, and the fewest and most rows that showed the message in a frame.
 */
const follow = (page, call, ...args) =>
  page.evaluate(
    async ([rows, forMs, message, name, given]) => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const log = document.querySelector('[role="log"]');
      const view = log.getBoundingClientRect();
      const mounted = () => [...document.querySelectorAll(rows)];
      const seen = mounted()
        .map((row) => ({ row, stood: row.getBoundingClientRect() }))
        .filter(({ stood }) => stood.bottom > view.top + 1 && stood.top < view.bottom);
      const followed = { moved: 0, fewest: Infinity, most: 0, inView: seen.length };
      globalThis.__mainArea[name](...given);
      for (const until = performance.now() + forMs; performance.now() < until;) {
        await frame();
        for (const { row, stood } of seen) {
          const by = row.isConnected ? Math.abs(row.getBoundingClientRect().top - stood.top) : null;
          followed.moved = Math.max(followed.moved, by ?? Infinity);
        }
        const shown = mounted().filter((row) => row.textContent.includes(message)).length;
        followed.fewest = Math.min(followed.fewest, shown);
        followed.most = Math.max(followed.most, shown);
      }
      return followed;
    },
    [ROWS, FOLLOWED_MS, `Message ${SENT_AT} `, call, args],
  );

/** Asserts that no row in view moved, and that the message showed once in every frame. */
function stood(told, { moved, fewest, most, inView }) {
  assert.ok(inView > 1, `${told}: ${inView} rows in view are too few to judge`);
  assert.equal(moved, 0, `${told}: a row in view moved by ${moved} px`);
  assert.deepEqual(
    [fewest, most],
    [1, 1],
    `${told}: the message showed ${fewest} to ${most} times`,
  );
}

/** The places of the items the last rows show, first to last. */
const lastRows = (page, count) =>
  page.evaluate(
    ([rows, from]) =>
      [...document.querySelectorAll(rows)]
        .sort((one, other) => Number(one.dataset.index) - Number(other.dataset.index))
        .slice(-from)
        .map((row) => Number(/Message (\d+)/u.exec(row.textContent)?.[1])),
    [ROWS, count],
  );

/** Each check by its name; `open` shows a conversation at rest at its end. */
export const ownMessageChecks = (theme, open) =>
  Object.entries(STANDS).map(([where, above]) => [
    `the person's message keeps its row as its copy comes late, ${where}, in ${theme}`,
    async (page) => {
      await open(page);
      await page.evaluate(() => globalThis.__mainArea.nameAgents());
      await page.evaluate((at) => globalThis.__mainArea.sendOwn(at), SENT_AT);
      await settle(page);
      await page.evaluate((at) => globalThis.__mainArea.join(at, true), LATER_AT);
      await settle(page);
      const log = await page.locator('[role="log"]').boundingBox();
      await page.mouse.move(log.x + log.width / 2, log.y + log.height / 3);
      if (above > 0) await page.mouse.wheel(0, -above);
      await settle(page);
      const told = `${theme}, ${where}`;
      stood(`${told}, as its copy keeps it waiting`, await follow(page, "lapseSends"));
      stood(`${told}, as the copy comes`, await follow(page, "arrive", "message", SENT_AT));
      await page.evaluate((at) => globalThis.__mainArea.arrive("reply", at), ANSWERED_AT);
      await page.locator('[role="log"]').focus();
      await page.keyboard.press("End");
      await settle(page);
      assert.deepEqual(
        await lastRows(page, 3),
        [1, SENT_AT, ANSWERED_AT],
        `${told}: the last rows are out of their order`,
      );
    },
  ]);
