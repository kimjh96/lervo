// What arrives at the live end of the main area harness: tool lines, replies, messages, and a
// growing reply, one after another and in a burst, and a reply that grows over a tool line. A row
// already there only rises, by what arrived, and never comes back down. ADE 0.27.12 held the dock's
// room in the newest row, so each arrival threw the view that far up and dropped it back a frame
// later (pli_7a1de43e).
/* global document, IntersectionObserver, MutationObserver, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { settle } from "./page-settle.mjs";

export const ROWS = '[role="log"] [data-index]:not([data-aside])';
/** The "Jump to latest" button, from the commit that brings it to the end of its leaving. */
const JUMP = 'main [data-arrival="rise"] button';

/** What arrives at the live end, in turn. */
const ARRIVALS = ["tool", "tool", "reply", "message", "growing", "tool", "reply", "message"];
/**
 * How far apart arrivals come, in ms: each at rest, and several within one entrance. `heldMs` is the
 * longest a frame is held, by a length that differs from one to the next, as on a busy machine. The
 * entrance of `043ea071c` moved the row itself, and WebKit then painted some late frames further
 * back in it than the frame before (pli_84bba1b0).
 */
const PACES = {
  "one by one": { everyMs: 350, heldMs: 0 },
  "in a burst": { everyMs: 60, heldMs: 0 },
  "one by one while frames come late": { everyMs: 350, heldMs: 90 },
};
/** The parts of `heldMs` that frames are held for, in turn. */
const HELD_PARTS = [0.2, 1, 0.5, 0, 0.8, 0.3];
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
 * row there before came down between two frames, how far the rows rose in all, and when "Jump to
 * latest" was there, though nobody left the end.
 */
const followArrivals = (page, { everyMs, heldMs }, arriving = CHANGES) =>
  page.evaluate(
    ([changes, every, holds, rows, jump, after]) =>
      new Promise((resolve) => {
        const down = [];
        const offered = [];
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
              // A row the list let go of in this frame has no box, and one it laid aside in it, far
              // above the view, has left the rows that stand one under another.
              .filter(
                ({ target, boundingClientRect }) =>
                  boundingClientRect.height > 0 && target.dataset.aside === undefined,
              )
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
          if (document.querySelector(jump) !== null) offered.push(Math.round(at));
          rose -= Math.min(0, ...moves);
          before = now;
          frames += 1;
          if (sent < changes.length && at >= changes[sent].after * every) {
            for (const [call, ...given] of changes[sent].calls)
              globalThis.__mainArea[call](...given);
            sent += 1;
            last = at;
          }
          if (sent === changes.length && at > last + after)
            resolve({ down, rose, offered, frames });
          else requestAnimationFrame(follow);
        };
        const follow = () => {
          const until = performance.now() + holds[frames % holds.length];
          while (performance.now() < until);
          const observer = new IntersectionObserver(painted);
          for (const row of document.querySelectorAll(rows)) observer.observe(row);
        };
        requestAnimationFrame(follow);
      }),
    [arriving, everyMs, HELD_PARTS.map((part) => part * heldMs), ROWS, JUMP, FOLLOWED_MS],
  );

/** Where in its entrance an arriving row is held, as parts of the entrance's time. */
const HELD_AT = [0, 0.25, 0.5, 1];

/**
 * What brings each row, by what arrives: a provider opens a reply before its first words, and the
 * reply arrives with them (pli_e47fb490).
 */
const ARRIVES = {
  tool: [["arrive", "tool", 10_000]],
  reply: [["arrive", "reply", 10_000]],
  message: [["arrive", "message", 10_000]],
  "reply that began without words": [
    ["arrive", "wordless", 10_000],
    ["grow", 10_000],
  ],
};

/**
 * Brings one row to the live end with `calls`, a few frames apart, and holds its entrance at each of
 * `HELD_AT`, so the machine's speed has no part in what is read. Answers whether the row was there
 * before the last call, and for each part how far the newest row there before has risen and how tall
 * the arriving row stands.
 */
const holdArrival = (page, calls) =>
  page.evaluate(
    async ([arriving, rows, parts]) => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const newest = () =>
        [...document.querySelectorAll(rows)].reduce((last, row) =>
          Number(row.dataset.index) > Number(last.dataset.index) ? row : last,
        );
      const before = newest();
      const rested = before.getBoundingClientRect().top;
      const [last, ...earlier] = arriving.toReversed();
      for (const [call, ...given] of earlier.toReversed()) {
        globalThis.__mainArea[call](...given);
        for (let count = 0; count < 3; count += 1) await frame();
      }
      const early = newest() !== before;
      const [call, ...given] = last;
      globalThis.__mainArea[call](...given);
      while (newest() === before) await frame();
      const row = newest();
      const moves = row.getAnimations();
      // A motion waits paused for the frame that first shows it, and one paused before is let run.
      while (moves.some(({ startTime }) => startTime === null)) await frame();
      for (const move of moves) move.pause();
      const held = [];
      for (const part of parts) {
        for (const move of moves) move.currentTime = move.effect.getComputedTiming().endTime * part;
        // The list follows a height in the frame that lays it out; the next one has painted it.
        await frame();
        await frame();
        held.push({
          part,
          rose: rested - before.getBoundingClientRect().top,
          height: row.getBoundingClientRect().height,
        });
      }
      return { early, moves: moves.length, held };
    },
    [calls, ROWS, HELD_AT],
  );

/**
 * What makes a reply's row taller while it opens, the least it must add to judge, in px, and what
 * the page needs first.
 */
const TALLER_WHILE_OPENING = {
  // The reply was there from the start of the opening, and grows by 8 sentences.
  "a reply that grows": {
    first: [],
    calls: Array.from({ length: 8 }, () => ["grow", 10_000]),
    least: 40,
  },
  // Another agent's item lands before the reply, whose speaker line then joins the row (pli_f0b04699).
  "a speaker line that joins a reply": {
    first: [["nameAgents"]],
    calls: [["join", 9_999]],
    least: 15,
  },
};

/**
 * Brings a reply to the live end, holds its entrance halfway, makes its row taller there with
 * `calls`, and then lets the entrance end. Answers how tall the row stood before and after that, at
 * the entrance's last moment, and once the entrance was over.
 */
const tallerWhileOpening = (page, calls) =>
  page.evaluate(
    async ([rows, changes]) => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const { arrive } = globalThis.__mainArea;
      const newest = () =>
        [...document.querySelectorAll(rows)].reduce((last, row) =>
          Number(row.dataset.index) > Number(last.dataset.index) ? row : last,
        );
      const last = newest();
      arrive("growing", 10_000);
      while (newest() === last) await frame();
      const row = newest();
      const moves = row.getAnimations();
      while (moves.some(({ startTime }) => startTime === null)) await frame();
      for (const move of moves) move.pause();
      const at = (part) => {
        for (const move of moves) move.currentTime = move.effect.getComputedTiming().endTime * part;
      };
      const height = () => row.getBoundingClientRect().height;
      // What the reply shows is over once its content keeps one height for this many frames.
      const settled = async () => {
        const tall = () => row.scrollHeight;
        for (let still = 0, was = tall(); still < 20; was = tall()) {
          await frame();
          still = tall() === was ? still + 1 : 0;
        }
      };
      at(0.5);
      await settled();
      const before = height();
      for (const [call, ...given] of changes) globalThis.__mainArea[call](...given);
      await settled();
      const grown = height();
      at(0.999);
      await frame();
      const ending = height();
      for (const move of moves) move.finish();
      await frame();
      await frame();
      return { moves: moves.length, before, grown, ending, after: height() };
    },
    [ROWS, calls],
  );

/**
 * How long after the reply's last scroll a row arrives, in ms: the scroll to the end is over by
 * then, and the virtualizer still takes the list for one that scrolls, which it does for 150 ms.
 */
const JUST_SCROLLED = { from: 80, to: 130 };
/** How often a reply grows at most for one frame to fall in that time, on a machine with few. */
const SCROLLS = 20;

/**
 * Lets a reply grow, and brings a tall one within `JUST_SCROLLED` of the scroll that followed it.
 * Answers how much shorter the list was ever laid out from one commit to the next since then, how
 * much longer it became, and how long after the scroll the row came: null when no frame fell there.
 */
const arriveJustScrolled = (page) =>
  page.evaluate(
    ([within, scrolls, growths, after]) =>
      new Promise((resolve) => {
        const { arrive, grow } = globalThis.__mainArea;
        const end = document.querySelector("[data-list-end]");
        const length = () => Number(/([\d.]+)px/.exec(end.style.insetBlockEnd)[1]);
        let scrolled = null;
        let grown = 0;
        const again = () => {
          scrolled = null;
          grown += 1;
          grow(10_000);
        };
        const log = document.querySelector('[role="log"]');
        log.addEventListener("scroll", () => (scrolled = performance.now()));
        const follow = (since) => {
          const started = length();
          let last = started;
          let shorter = 0;
          new MutationObserver(() => {
            shorter = Math.max(shorter, last - length());
            last = length();
          }).observe(end, { attributes: true, attributeFilter: ["style"] });
          arrive("growing", 10_001);
          for (let count = 0; count < growths; count += 1) grow(10_001);
          setTimeout(() => resolve({ since, shorter, longer: last - started }), after);
        };
        const frame = () => {
          const since = scrolled === null ? 0 : performance.now() - scrolled;
          if (since >= within.from && since <= within.to) return follow(since);
          if (since > within.to) {
            if (grown === scrolls) return resolve({ since: null });
            again();
          }
          requestAnimationFrame(frame);
        };
        arrive("growing", 10_000);
        setTimeout(() => {
          again();
          requestAnimationFrame(frame);
        }, after);
      }),
    [JUST_SCROLLED, SCROLLS, LONG_GROWTH, FOLLOWED_MS],
  );

/** Each check of what arrives by its name; `open` shows a conversation at rest at its end. */
export const arrivalChecks = (theme, open) => [
  ...Object.entries(PACES).map(([pace, coming]) => [
    `what arrives at the live end ${pace} only raises the rows there and never brings "Jump to latest", in ${theme}`,
    async (page) => {
      await open(page);
      const { down, rose, offered, frames } = await followArrivals(page, coming);
      const worst = down.filter(({ px }) => px > DOWN_TOLERANCE);
      assert.deepEqual(worst, [], `${theme}, ${pace}: rows came down in ${frames} frames`);
      assert.ok(rose > 200, `${theme}, ${pace}: the arrivals raised the rows ${rose} px`);
      assert.deepEqual(
        offered,
        [],
        `${theme}, ${pace}: "Jump to latest" was there at the end in ${offered.length} of ${frames} frames`,
      );
    },
  ]),
  ...Object.entries(ARRIVES).map(([kind, calls]) => [
    `a ${kind} that arrives at the live end opens its space as it fades in, in ${theme}`,
    async (page) => {
      await open(page);
      const { early, moves, held } = await holdArrival(page, calls);
      const told = `${theme}, ${kind}: ${JSON.stringify(held)}`;
      assert.ok(!early, `${told}: the row was there before it had anything to show`);
      assert.ok(moves > 0, `${told}: the row arrived without an entrance`);
      const [start, , half, end] = held;
      assert.ok(end.rose > 20, `${told}: the arrival raised the rows too little to judge`);
      assert.ok(start.rose <= DOWN_TOLERANCE, `${told}: the rows rose before the row opened`);
      assert.ok(
        half.rose > DOWN_TOLERANCE && half.rose < end.rose - DOWN_TOLERANCE,
        `${told}: the rows were not on their way halfway through`,
      );
      for (const { rose, height } of held)
        assert.ok(
          Math.abs(rose - height) <= DOWN_TOLERANCE,
          `${told}: the rows rose by another height than the row's`,
        );
    },
  ]),
  ...Object.entries(TALLER_WHILE_OPENING).map(([what, { first, calls, least }]) => [
    `${what} while its row opens shows then, not as the opening ends, in ${theme}`,
    async (page) => {
      await open(page);
      await page.evaluate((named) => {
        for (const [call, ...given] of named) globalThis.__mainArea[call](...given);
      }, first);
      await settle(page);
      const { moves, before, grown, ending, after } = await tallerWhileOpening(page, calls);
      const told = `${theme}: ${JSON.stringify({ before, grown, ending, after })}`;
      assert.ok(moves > 0, `${told}: the row arrived without an entrance`);
      assert.ok(after - before > least, `${told}: the row grew too little to judge`);
      assert.ok(grown - before > least / 2, `${told}: the opening row kept its growth back`);
      assert.ok(
        Math.abs(after - ending) <= DOWN_TOLERANCE,
        `${told}: the row changed its height in the frame its opening ended`,
      );
    },
  ]),
  [
    `a reply that grows by a long text only raises the tool line under it, in ${theme}`,
    async (page) => {
      await open(page);
      const { down, rose, frames } = await followArrivals(
        page,
        PACES["one by one"],
        GROWS_OVER_TOOL,
      );
      const worst = down.filter(({ px }) => px > DOWN_TOLERANCE);
      assert.deepEqual(worst, [], `${theme}: rows came down in ${frames} frames`);
      assert.ok(rose > 200, `${theme}: the arrivals raised the rows ${rose} px`);
    },
  ],
  [
    `a tall reply that arrives just after a scroll never makes the list shorter, in ${theme}`,
    async (page) => {
      await open(page);
      const { since, shorter, longer } = await arriveJustScrolled(page);
      assert.ok(
        since !== null,
        `${theme}: no frame fell just after a scroll, so nothing was judged`,
      );
      const told = `${theme}, ${Math.round(since)} ms after a scroll`;
      assert.ok(longer > 200, `${told}: the reply made the list only ${longer} px longer`);
      assert.ok(shorter <= DOWN_TOLERANCE, `${told}: the list went ${shorter} px back`);
    },
  ],
];
