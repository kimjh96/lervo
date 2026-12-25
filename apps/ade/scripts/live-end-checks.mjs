// The live end's checks in the main area harness: tool lines, replies, messages, and a growing reply
// arrive at a conversation's end, one after another and in a burst. A row already there only rises,
// by what arrived, and never comes back down. ADE 0.27.12 held the dock's room in the newest row, so
// each arrival threw the view that far up and dropped it back a frame later (pli_7a1de43e).
/* global document, IntersectionObserver, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

const ROWS = '[role="log"] [data-index]';

/** What arrives at the live end, in turn. */
const ARRIVALS = ["tool", "tool", "reply", "message", "growing", "tool", "reply", "message"];
/** How far apart arrivals come, in ms: each at rest, and several within one entrance. */
const PACES = { "one by one": 350, "in a burst": 60 };
/** How many times the growing reply grows before the next arrival. */
const GROWTHS = 7;
/**
 * Everything the live end receives, in order, each `after` the first in arrivals' gaps. A frame
 * brings one at most, so a run whose frames are slower than the gap still brings every one
 * (pli_37dfcaac).
 */
const CHANGES = ARRIVALS.flatMap((kind, index) => [
  { after: index, call: ["arrive", kind, 10_000 + index] },
  ...(kind === "growing"
    ? Array.from({ length: GROWTHS }, (_, grown) => ({
        after: index + (grown + 1) / (GROWTHS + 1),
        call: ["grow", 10_000 + index],
      }))
    : []),
]);
/** How long rows are followed after the last change, in ms: past every entrance. */
const FOLLOWED_MS = 600;
/** How far a row may stand lower than before, in px: a scroll rests on whole pixels. */
const DOWN_TOLERANCE = 1;

/**
 * Brings `CHANGES` to the live end, arrivals `everyMs` apart, and follows where each row is painted. A
 * new intersection observer each frame answers with the places of that frame's own paint: they are taken
 * after its resize observers moved rows, and no later task has a part in them. Answers how far any
 * row there before came down between two frames, and how far the rows rose in all.
 */
const followArrivals = (page, everyMs) =>
  page.evaluate(
    ([changes, every, rows, after]) =>
      new Promise((resolve) => {
        const down = [];
        let rose = 0;
        let before = new Map();
        let sent = 0;
        let frames = 0;
        let last = 0;
        const started = performance.now();
        const painted = (entries, observer) => {
          observer.disconnect();
          const now = new Map(
            entries
              // A row the list let go of in this frame has no box.
              .filter(({ boundingClientRect }) => boundingClientRect.height > 0)
              .map(({ target, boundingClientRect }) => [
                target.dataset.index,
                boundingClientRect.top,
              ]),
          );
          const moves = [...now]
            .filter(([index]) => before.has(index))
            .map(([index, top]) => top - before.get(index));
          const at = performance.now() - started;
          const lowest = Math.max(0, ...moves);
          if (lowest > 0) down.push({ at: Math.round(at), px: lowest });
          rose -= Math.min(0, ...moves);
          before = now;
          frames += 1;
          if (sent < changes.length && at >= changes[sent].after * every) {
            const [call, ...given] = changes[sent].call;
            globalThis.__mainArea[call](...given);
            sent += 1;
            last = at;
          }
          if (sent === changes.length && at > last + after) resolve({ down, rose, frames });
          else requestAnimationFrame(follow);
        };
        const follow = () => {
          const observer = new IntersectionObserver(painted);
          for (const row of document.querySelectorAll(rows)) observer.observe(row);
        };
        requestAnimationFrame(follow);
      }),
    [CHANGES, everyMs, ROWS, FOLLOWED_MS],
  );

/**
 * Follows the room from the newest row to the message box while `text` is typed into it and then
 * cleared, so the dock grows and shrinks. Answers the least and the most room any painted frame
 * showed, and how far the message box moved.
 */
const followDock = async (page, text) => {
  await page.evaluate((rows) => {
    const field = document.querySelector("textarea");
    const seen = { rooms: [], tops: [], following: true };
    globalThis.__dockSeen = seen;
    const follow = () => {
      const newest = [...document.querySelectorAll(rows)].at(-1);
      const observer = new IntersectionObserver((entries) => {
        observer.disconnect();
        const box = (target) => entries.find((entry) => entry.target === target).boundingClientRect;
        seen.rooms.push(box(field).top - box(newest).bottom);
        seen.tops.push(box(field).top);
        if (seen.following) requestAnimationFrame(follow);
      });
      observer.observe(field);
      observer.observe(newest);
    };
    requestAnimationFrame(follow);
  }, ROWS);
  for (const typed of [text, ""]) {
    await page.locator("textarea").fill(typed);
    await page.waitForTimeout(FOLLOWED_MS);
  }
  return page.evaluate(() => {
    const { rooms, tops } = globalThis.__dockSeen;
    globalThis.__dockSeen.following = false;
    const least = Math.min(...rooms);
    return { least, most: Math.max(...rooms), moved: Math.max(...tops) - Math.min(...tops) };
  });
};

/** Each check by its name; `open` shows the conversation at rest at its end. */
export const liveEndChecks = (theme, open) => [
  ...Object.entries(PACES).map(([pace, everyMs]) => [
    `what arrives at the live end ${pace} only raises the rows there, in ${theme}`,
    async (page) => {
      await open(page);
      const { down, rose, frames } = await followArrivals(page, everyMs);
      const worst = down.filter(({ px }) => px > DOWN_TOLERANCE);
      assert.deepEqual(worst, [], `${theme}, ${pace}: rows came down in ${frames} frames`);
      assert.ok(rose > 200, `${theme}, ${pace}: the arrivals raised the rows ${rose} px`);
    },
  ]),
  [
    `a dock that grows and shrinks at the live end keeps its room under the newest row, in ${theme}`,
    async (page) => {
      await open(page);
      const { least, most, moved } = await followDock(page, "a\nb\nc");
      assert.ok(moved > 20, `${theme}: the message box grew ${moved} px`);
      assert.ok(most - least < 1, `${theme}: the room went from ${least} to ${most} px`);
    },
  ],
];
