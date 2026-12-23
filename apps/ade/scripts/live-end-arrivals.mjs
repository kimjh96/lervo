// What arrives at the live end of the main area harness: tool lines, replies, messages, and a
// growing reply, one after another and in a burst, and a reply that grows over a tool line. A row
// already there only rises, by what arrived, and never comes back down. ADE 0.27.12 held the dock's
// room in the newest row, so each arrival threw the view that far up and dropped it back a frame
// later (pli_7a1de43e).
/* global document, IntersectionObserver, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

export const ROWS = '[role="log"] [data-index]:not([data-aside])';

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
  { after: index, calls: [["arrive", kind, 10_000 + index]] },
  ...(kind === "growing"
    ? Array.from({ length: GROWTHS }, (_, grown) => ({
        after: index + (grown + 1) / (GROWTHS + 1),
        calls: [["grow", 10_000 + index]],
      }))
    : []),
]);
/** How many times a reply grows over a tool line, and by how many sentences each time. */
const LONG_GROWTHS = 3;
const LONG_GROWTH = 32;
/**
 * A reply with a tool line under it that grows by a long text at once, which flows in over a few
 * frames, each taller than the dock's room. The first of them takes the view to the end. The next
 * makes the scroll area longer before the virtualizer has seen that scroll settle, so it scrolls
 * again just before it measures the row, and renders the growth late (pli_ea76bd83).
 */
const GROWS_OVER_TOOL = [
  { after: 0, calls: [["arrive", "growing", 10_000]] },
  { after: 1, calls: [["arrive", "tool", 10_001]] },
  ...Array.from({ length: LONG_GROWTHS }, (_, index) => ({
    after: index + 2,
    calls: Array.from({ length: LONG_GROWTH }, () => ["grow", 10_000]),
  })),
];
/** How long rows are followed after the last change, in ms: past every entrance. */
export const FOLLOWED_MS = 600;
/** How far a row may stand lower than before, in px: a scroll rests on whole pixels. */
export const DOWN_TOLERANCE = 1;

/**
 * Brings `changes` to the live end, arrivals `everyMs` apart, and follows where each row is painted. A new
 * intersection observer each frame answers with the places of that frame's own paint: they are taken
 * after its resize observers moved rows, and no later task has a part in them. Answers how far any
 * row there before came down between two frames, and how far the rows rose in all.
 */
const followArrivals = (page, everyMs, arriving = CHANGES) =>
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
            for (const [call, ...given] of changes[sent].calls)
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
    [arriving, everyMs, ROWS, FOLLOWED_MS],
  );

/** Each check of what arrives by its name; `open` shows a conversation at rest at its end. */
export const arrivalChecks = (theme, open) => [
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
    `a reply that grows by a long text only raises the tool line under it, in ${theme}`,
    async (page) => {
      await open(page);
      const everyMs = PACES["one by one"];
      const { down, rose, frames } = await followArrivals(page, everyMs, GROWS_OVER_TOOL);
      const worst = down.filter(({ px }) => px > DOWN_TOLERANCE);
      assert.deepEqual(worst, [], `${theme}: rows came down in ${frames} frames`);
      assert.ok(rose > 200, `${theme}: the arrivals raised the rows ${rose} px`);
    },
  ],
];
