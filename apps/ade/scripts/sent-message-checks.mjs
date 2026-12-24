// The check of a message sent into a conversation in which agents worked long after the owner's last
// message. The window then holds agents' work alone, with earlier history before it, and the list
// started at the owner's first message after the window's first item. So a sent message became the
// start, and every row before it left the list (pli_bca061c1).
/* global document, IntersectionObserver, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { settle } from "./page-settle.mjs";

/** The items of one page from the session host (`PAGE_ITEMS`). */
const PAGE_ITEMS = 100;
/** Longer than the check follows, so no page lands and nothing but the send can change the rows. */
const NEVER_MS = 60_000;
/** How long the rows are followed after the send, in ms: past the message's entrance. */
const FOLLOWED_MS = 1000;
/** The place of the sent message, past every item of the history. */
const SENT_AT = 10_001;

/**
 * Sends a message and follows, frame by frame as painted, whether the newest row from before the send
 * stands in the view. Answers how many frames were followed, how many missed that row, and the fewest
 * rows a frame painted in the view.
 */
const followSend = (page) =>
  page.evaluate(
    ([at, forMs]) =>
      new Promise((resolve) => {
        const log = document.querySelector('[role="log"]');
        const rows = () => [...log.querySelectorAll("[data-index]")];
        const newest = rows().at(-1).textContent;
        const seen = { frames: 0, missed: 0, fewest: Infinity };
        const started = performance.now();
        const painted = (entries, observer) => {
          observer.disconnect();
          const inView = entries.filter((entry) => entry.isIntersecting);
          seen.frames += 1;
          if (!inView.some(({ target }) => target.textContent === newest)) seen.missed += 1;
          seen.fewest = Math.min(seen.fewest, inView.length);
          if (performance.now() - started > forMs) resolve(seen);
          else requestAnimationFrame(follow);
        };
        const follow = () => {
          const observer = new IntersectionObserver(painted, { root: log });
          for (const row of rows()) observer.observe(row);
        };
        globalThis.__mainArea.arrive("message", at);
        requestAnimationFrame(follow);
      }),
    [SENT_AT, FOLLOWED_MS],
  );

/** Each check by its name; `open` shows a conversation at rest, whose place the history takes. */
export const sentMessageChecks = (theme, open) => [
  [
    `a message sent after agents' work alone keeps the rows before it, in ${theme}`,
    async (page) => {
      await open(page);
      await page.evaluate(
        ([count, items, late]) => globalThis.__mainArea.showAgentsWork(count, items, late),
        [PAGE_ITEMS * 2, PAGE_ITEMS, NEVER_MS],
      );
      await settle(page);
      const { frames, missed, fewest } = await followSend(page);
      assert.equal(
        missed,
        0,
        `${theme}: the row before the message was out of view in ${missed} of ${frames} frames, down to ${fewest} rows`,
      );
    },
  ],
];
