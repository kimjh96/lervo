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
/** How far a row may stand lower than before, in px: a scroll rests on whole pixels. */
const DOWN_TOLERANCE = 1;

/**
 * Brings `ARRIVALS` to the live end, `everyMs` apart, and follows where each row is painted. A new
 * intersection observer each frame answers with the places of that frame's own paint: they are taken
 * after its resize observers moved rows, and no later task has a part in them. Answers how far any
 * row there before came down between two frames, and how far the rows rose in all.
 */
const followArrivals = (page, everyMs) =>
  page.evaluate(
    ([arrivals, every, rows]) =>
      new Promise((resolve) => {
        const growing = arrivals.indexOf("growing");
        const down = [];
        let rose = 0;
        let before = new Map();
        let sent = 0;
        let grown = 0;
        let frames = 0;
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
          if (sent < arrivals.length && at >= sent * every) {
            globalThis.__mainArea.arrive(arrivals[sent], 10_000 + sent);
            sent += 1;
          } else if (sent === growing + 1 && at >= growing * every + (grown + 1) * (every / 8)) {
            globalThis.__mainArea.grow(10_000 + growing);
            grown += 1;
          }
          if (at > arrivals.length * every + 600) resolve({ down, rose, frames, grown });
          else requestAnimationFrame(follow);
        };
        const follow = () => {
          const observer = new IntersectionObserver(painted);
          for (const row of document.querySelectorAll(rows)) observer.observe(row);
        };
        requestAnimationFrame(follow);
      }),
    [ARRIVALS, everyMs, ROWS],
  );

/** Each check by its name; `open` shows the conversation at rest at its end. */
export const liveEndChecks = (theme, open) =>
  Object.entries(PACES).map(([pace, everyMs]) => [
    `what arrives at the live end ${pace} only raises the rows there, in ${theme}`,
    async (page) => {
      await open(page);
      const { down, rose, frames, grown } = await followArrivals(page, everyMs);
      const worst = down.filter(({ px }) => px > DOWN_TOLERANCE);
      assert.deepEqual(worst, [], `${theme}, ${pace}: rows came down in ${frames} frames`);
      assert.ok(grown > 0, `${theme}, ${pace}: the growing reply never grew`);
      assert.ok(rose > 200, `${theme}, ${pace}: the arrivals raised the rows ${rose} px`);
    },
  ]);
