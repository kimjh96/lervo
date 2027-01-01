// What the frames of a change to a conversation whose rows are still read must add up to
// (`view-wait-checks.mjs` reads them).
import assert from "node:assert/strict";

import { REPOSITORY_ROOT } from "./interface-sources.mjs";
import { readTokensSync } from "./token-file.mjs";

/** The least of a conversation the main area may show in a frame, of 1. */
const LEAST = 0.9;
/** The most it may show: more, and a conversation that had left stands over the next one again. */
const MOST = 1.05;
/** How long a wait lasts before the words name it, in ms. */
const WAIT_MS = Number.parseFloat(
  readTokensSync(REPOSITORY_ROOT, "the view wait checks").motion.duration.wait.$value,
);
/** A frame's time, and how far frames may fall behind in all before a page counts as held up. */
const FRAME_MS = 17;
const ON_TIME_MS = 20;
/**
 * How many frames the page may paint with the rows there before the conversation begins to show. It
 * painted 1 or 2 in 300 changes on a busy Mac; a place that waited 350 ms more painted 8 to 24.
 */
const HELD_FRAMES = 5;

export function assertWhole(sum, scene) {
  assert.ok(
    sum >= LEAST && sum <= MOST,
    `${scene} the main area shows ${sum.toFixed(2)} of a view`,
  );
}

/**
 * A conversation whose rows are there begins to show within a few painted frames. Counted in frames,
 * since a slow page paints them late, and a place that waits on for no reason paints many meanwhile.
 */
function assertComesOnceReady(frames, scene) {
  for (const step of new Set(frames.map((frame) => frame.step))) {
    const ready = frames.filter((frame) => frame.step === step && frame.ready);
    const shown = ready.findIndex(({ now }) => now > 0);
    const held = shown < 0 ? ready.length : shown;
    assert.ok(
      held <= HELD_FRAMES,
      `${scene}: ${held} frames passed with the rows there and not shown`,
    );
  }
}

/** Every frame shows one whole screen: a conversation, the words, or those that cross. */
export function assertOneScreen(frames, scene) {
  for (const { at, old, words, now } of frames)
    assertWhole(
      old + words + now,
      `${scene}: at ${at} ms, with the old one at ${old.toFixed(2)}, the words at ${words.toFixed(2)}, and the new one at ${now.toFixed(2)},`,
    );
  assert.ok(frames.at(-1).now > 0.99, `${scene}: the new one ends at ${frames.at(-1).now}`);
  assertComesOnceReady(frames, scene);
}

/**
 * When the wait the words name began: with the first change after the last conversation seen on its way
 * in. One that came and went between two frames began it later, so this never says it too late.
 */
function waitedSince(frames, named) {
  const seen = frames.slice(0, named).findLast(({ now }) => now > 0)?.step ?? -1;
  return frames.find(({ step }) => step > seen).since;
}

/**
 * The same for rows that come before the wait is over: the old conversation crosses into the new one
 * and no words show. Only a page that was held up names the wait, since its rows then show past it:
 * words that come sooner, or on a page that painted in time, fail.
 */
export function assertCrossesUnnamed(frames, scene) {
  assertOneScreen(frames, scene);
  const named = frames.findIndex(({ words }) => words > 0);
  if (named === -1) return;
  const since = waitedSince(frames, named);
  const painted = [since, ...frames.slice(0, named + 1).map(({ at }) => at)].filter(
    (at) => at >= since,
  );
  const behind = painted
    .slice(1)
    .reduce((sum, at, each) => sum + Math.max(0, at - painted[each] - FRAME_MS), 0);
  const waited = frames[named].at - since;
  assert.ok(
    waited >= WAIT_MS && behind > ON_TIME_MS,
    `${scene}: the words named a wait of ${waited} ms, with frames ${behind} ms behind`,
  );
}
