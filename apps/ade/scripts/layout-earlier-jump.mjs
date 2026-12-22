// The jump to the latest from a window that ends before the live end, after a reconnect that missed
// more than a page (ADE motion, "Following the stream"; pli_3ad6d6d7). The jump lands at the live end
// in the commit that shows the newest page; a newest page that fails ends the jump where the reader
// is, shows its code above the jump, and lets the reader scroll down to the live end with no row
// moved and no scroll written. Split from `layout-earlier.mjs`, which reads the earlier pages.
/* global document -- handed to the page */
import assert from "node:assert/strict";

import { readBackAndReconnect } from "./layout-read-back.mjs";
import { REST_READ_MS, rested, turn } from "./layout-reader-frames.mjs";
import {
  RESTED_PX,
  scrolledEnough,
  STEP_PX,
  STEPS,
  STILL_PX,
  note,
} from "./layout-reader-steps.mjs";

/** Where the view stands from the list's end, whether the newest row shows, and whether it is live. */
const atTheEnd = (page) =>
  page.evaluate(() => {
    const log = document.querySelector('[role="log"]');
    const view = log.getBoundingClientRect();
    const newest = Array.from(log.querySelectorAll("[data-index]")).at(-1)?.getBoundingClientRect();
    return {
      scrollTop: log.scrollTop,
      newestInView:
        newest !== undefined && newest.bottom <= view.bottom + 1 && newest.bottom > view.top,
      // The dock marks a live view, whose jump leaves.
      live: document.querySelector("[data-live]") !== null,
      holdsLiveEnd: globalThis.__layout.earlierHoldsLiveEnd(),
    };
  });

/**
 * Turns the wheel down from where the reader rests until the window holds the live end, resting
 * where the list shows no more below them so the later page waiting there lands, and notes each
 * step whose held row strayed in a painted frame, and each rest that moved the row. `reached` is
 * the loop's own reading of the window: the harness agent adds a reply about once a second, and
 * while the reader reads back a full window that reply lands as a later page again (window.ts
 * `atLiveEnd`), so a second read after the loop can find the live end gone. That second read
 * failed the scene in CI run 50489001878 at 8c46d6c9b after the loop had seen the live end.
 *
 * The steps' bound counts from each later page that lands, as `scrollDown`'s does
 * (pli_c053a5bb): how far the live end stands below the reader is the platform's text layout, and
 * each rest that waits for a page is a step. Counted from the first step, the reader on Linux CI
 * spent all 2,400 steps 92,337 px from the start, and the window held the live end in the read of
 * that last step (run 50769265526 at 695a69797).
 */
const readDownToTheLiveEnd = async (page) => {
  const found = { strays: [], rests: [] };
  const moves = [];
  let steps = 0;
  // The step a later page last landed in, and how many had landed before the step.
  let landed = 0;
  let pages = null;
  let last = null;
  let reached = false;
  for (
    ;
    steps - landed < STEPS &&
    !(reached = await page.evaluate(() => globalThis.__layout.earlierHoldsLiveEnd()));
    steps += 1
  ) {
    last = await turn(page, -STEP_PX);
    note(steps, last, found);
    if (pages !== null && last.laterLanded !== pages) landed = steps;
    pages = last.laterLanded;
    if (Math.abs(last.scrolled) < STILL_PX) {
      const rest = await rested(page, REST_READ_MS);
      if (rest.moved === null || Math.abs(rest.moved) >= RESTED_PX)
        moves.push({ step: steps, rest });
    }
  }
  return { ...found, moves, steps, last, reached };
};

/** The checks; each opens the layout page itself. */
export const earlierJumpChecks = {
  "a jump to the latest from a window that ends before the live end goes to the end once the newest page shows":
    async (page) => {
      // The newest page answers only after the jump commits, as the session host's does: the view
      // is not live until it shows, so the jump moves the view in that commit (Bora on
      // pli_3ad6d6d7: the jump stayed 2000 px up, following).
      await page.evaluate(() => globalThis.__layout.earlier());
      await page.waitForSelector('[role="log"] [data-index]');
      await page.waitForTimeout(800);
      assert.ok(
        await readBackAndReconnect(page),
        "the window never ended before the live end after a reconnect",
      );
      await page.waitForTimeout(REST_READ_MS);
      await page.evaluate(() => globalThis.__layout.earlierHoldLatest());
      await page.getByRole("button", { name: "Jump to latest" }).click();
      assert.ok(
        await page.evaluate(() => globalThis.__layout.earlierLatestAsked()),
        "the jump asked for no newest page",
      );
      const waiting = await atTheEnd(page);
      assert.ok(
        await page.evaluate(() => globalThis.__layout.earlierLandLatest()),
        "no newest page waited to land",
      );
      await page.waitForTimeout(REST_READ_MS);
      const landed = await atTheEnd(page);
      // The agent keeps working at the live end: the view stays there as its reply grows.
      await page.waitForTimeout(REST_READ_MS);
      const following = await atTheEnd(page);
      for (const [when, seen] of [
        ["once the newest page showed", landed],
        ["as the reply grew after it", following],
      ])
        assert.ok(
          seen.holdsLiveEnd && seen.scrollTop >= -STILL_PX && seen.newestInView && seen.live,
          `the view is not at the live end ${when}: ${JSON.stringify({ waiting, landed, following })}`,
        );
    },
  "a jump to the latest whose newest page fails shows its code and moves no row when the reader scrolls to the live end":
    async (page) => {
      // A jump whose newest page failed stayed and waited, following, so the later page the reader
      // scrolled to that brought the live end landed the jump under their moving hand (Bora on
      // pli_3ad6d6d7 at e4f6b197d). The failed read ends the jump where the reader is and shows
      // its code above the jump.
      await page.evaluate(() => globalThis.__layout.earlier());
      await page.waitForSelector('[role="log"] [data-index]');
      await page.waitForTimeout(800);
      assert.ok(
        await readBackAndReconnect(page),
        "the window never ended before the live end after a reconnect",
      );
      await page.waitForTimeout(REST_READ_MS);
      await page.evaluate(() => globalThis.__layout.earlierHoldLatest());
      await page.getByRole("button", { name: "Jump to latest" }).click();
      assert.ok(
        await page.evaluate(() => globalThis.__layout.earlierLatestAsked()),
        "the jump asked for no newest page",
      );
      assert.ok(
        await page.evaluate(() => globalThis.__layout.earlierFailLatest()),
        "no newest page waited to fail",
      );
      await page.waitForTimeout(REST_READ_MS);
      const failed = await atTheEnd(page);
      const code = page.getByText(/request_timeout/u);
      assert.ok(
        (await code.count()) === 1 && (await code.isVisible()),
        `the failed jump shows no code above the jump: ${JSON.stringify(failed)}`,
      );
      assert.ok(
        !failed.holdsLiveEnd && !failed.live,
        `the failed jump moved the window: ${JSON.stringify(failed)}`,
      );
      const down = await readDownToTheLiveEnd(page);
      scrolledEnough("scrolling down after the failed jump", down);
      assert.ok(
        down.reached,
        `the reader never brought the live end into the window: ${JSON.stringify({ steps: down.steps, last: down.last })}`,
      );
      const rest = await rested(page, REST_READ_MS);
      assert.deepEqual(
        { strays: down.strays.slice(0, 12), moves: down.moves.slice(0, 4) },
        { strays: [], moves: [] },
        `after the failed jump, the held row strayed in ${String(down.strays.length)} of ${String(down.steps)} steps, and ${String(down.moves.length)} rests moved it`,
      );
      assert.ok(
        rest.moved !== null && Math.abs(rest.moved) < RESTED_PX,
        `the held row moved ${String(rest.moved)} px once the window held the live end after the failed jump: ${JSON.stringify(rest)}`,
      );
      assert.equal(
        await code.count(),
        0,
        "the failed jump's code stayed once the window held the live end",
      );
    },
};
