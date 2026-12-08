// The status line's frame judge (Lervo ADE rooms, "The working line"), ported from the mockups the
// owner confirmed on 2026-12-06 and 2026-12-07. `check-status-line.mjs` reads a scene's 16 ms frames and fails on
// anything it finds.

import { isCut } from "./frame-cut.mjs";

/**
 * A text whose place moves more than this in one 16 ms frame, and more than `CUT` times as far as in
 * the frame before, jumped: an eased move speeds up over frames, while a cut moves at once.
 */
const JUMP_PX = 12;
const CUT = 3;
/** The time between two frames the check reads. */
const FRAME_MS = 16;

/** The dot stays still: its place may move at most this far between two frames. */
const DOT_MOVE_PX = 0.5;

/**
 * An ended animation that still holds the line in this many last frames was left behind: a host that
 * hears a fade end three frames late keeps it that long before the next half cancels it.
 */
const REST_FRAMES = 6;

/**
 * What a person would see go wrong on the line: a frame with nothing on it between two that both
 * say something (`empty`), a text that dims and comes back while it stays the same (`blink`), two
 * contents of one place at once (`overlap`), a separator with no words beside it (`orphan`),
 * words whose place moves at once instead of easing (`jump`), words whose animation does not run,
 * as a working clause's sweep that stopped (`stalled`), an animation a change started that ended
 * and still holds the line through its last frames (`leftover`), which would pin a place's width or
 * a word's opacity after the change, and a dot that pops (`pop`). Where the scene says when its
 * places settle, it also finds words that still move a frame after that (`late`). Each lists the
 * times it happens, the texts as `text@ms`.
 */
export function judge(frames, settlesBy) {
  const inks = frames.map((frame) => frame.ink);
  // Nothing on the line between two frames that both say something: the line folded and opened.
  const first = inks.findIndex((ink) => ink > 0.5);
  const last = inks.findLastIndex((ink) => ink > 0.5);
  const empty = frames
    .filter((frame, at) => at > first && at < last && frame.ink < 0.05)
    .map((frame) => frame.t);
  const overlap = frames.filter((frame) => frame.overlap > 1).map((frame) => frame.t);
  const stalled = frames.flatMap((frame) => frame.stalled.map((text) => `${text}@${frame.t}`));
  const end = frames.at(-1);
  const resting = frames.slice(-REST_FRAMES);
  const leftover = (end?.held ?? [])
    .filter((animation) => resting.every((frame) => (frame.held ?? []).includes(animation)))
    .map((animation) => `${animation}@${end?.t}`);
  return {
    empty,
    blink: blinks(frames),
    overlap,
    orphan: orphans(frames),
    jump: jumps(frames),
    stalled,
    leftover,
    late: settlesBy === undefined ? [] : lateMoves(frames, settlesBy),
    pop: pops(frames),
  };
}

/**
 * The state dot changing in a way the eye catches (owner, 2026-12-07): gone while the line says
 * something (`gone@ms`), moved while it stays (`moved@ms`), its own opacity cut in one frame, as
 * `frame-cut.mjs` judges a cut (`dimmed@ms`), or its color changed in one frame with none between, as a
 * dot put back in another state would (`recolored@ms`). The line coming and going takes the dot
 * with it, so a dot the line has not fully shown counts only for its color and its own opacity.
 */
function pops(frames) {
  const found = [];
  const said = (frame) => frame.texts.some((each) => each.opacity > 0.9);
  const whole = (dot) => dot !== null && dot.own > 0 && dot.seen / dot.own > 0.99;
  for (const [at, frame] of frames.entries()) {
    const { dot } = frame;
    if (said(frame) && (dot === null || dot.seen < 0.05)) found.push(`gone@${frame.t}`);
    const before = frames[at - 1]?.dot ?? null;
    if (dot === null || before === null) continue;
    if (
      whole(dot) &&
      whole(before) &&
      Math.max(Math.abs(dot.left - before.left), Math.abs(dot.top - before.top)) > DOT_MOVE_PX
    )
      found.push(`moved@${frame.t}`);
    const earlier = frames[at - 2]?.dot ?? null;
    const sooner = earlier === null ? 0 : Math.abs(before.own - earlier.own);
    if (isCut(Math.abs(dot.own - before.own), sooner)) found.push(`dimmed@${frame.t}`);
    // A change that starts and ends between the same two frames had nothing between.
    const later = frames[at + 1]?.dot ?? null;
    if (
      dot.color !== before.color &&
      (earlier === null || earlier.color === before.color) &&
      (later === null || later.color === dot.color)
    )
      found.push(`recolored@${frame.t}`);
  }
  return found;
}

/**
 * A text whose opacity falls below 0.5 from above 0.9 and rises back above 0.9 while nothing new
 * took its place meanwhile. A text shown twice in one frame counts once, at its most visible, and
 * one that leaves the line and returns blinks as much as one that fades in place; one that gave way
 * to another text, shown whole, and later came back changed twice, which the line is there to show.
 */
function blinks(frames) {
  const all = new Set(frames.flatMap((frame) => frame.texts.map((each) => each.text)));
  const series = new Map([...all].map((text) => [text, []]));
  for (const frame of frames) {
    const best = new Map([...all].map((text) => [text, 0]));
    for (const { text, opacity } of frame.texts)
      best.set(text, Math.max(best.get(text) ?? 0, opacity));
    for (const [text, opacity] of best) series.get(text).push([frame.t, opacity]);
  }
  const whole = frames.map(
    (frame) => new Set(frame.texts.filter((each) => each.opacity > 0.9).map((each) => each.text)),
  );
  const found = [];
  for (const [text, list] of series) {
    let high = false;
    let dipped = null;
    for (const [at, [t, opacity]] of list.entries()) {
      if (opacity > 0.9) {
        if (dipped !== null) {
          const before = whole[dipped.at];
          const replaced = whole
            .slice(dipped.at + 1, at)
            .some((shown) => [...shown].some((other) => other !== text && !before.has(other)));
          if (!replaced) found.push(`${text}@${dipped.t}`);
        }
        high = true;
        dipped = null;
      } else if (high && opacity < 0.5 && dipped === null) dipped = { t, at: at - 1 };
    }
  }
  return found;
}

/** A separator that shows while the words on a side of it do not. */
function orphans(frames) {
  return frames
    .filter((frame) => {
      const texts = frame.texts
        .filter((each) => each.opacity > 0.3)
        .sort((a, b) => a.left - b.left);
      return texts.some(
        (each, at) => /^[,·]$/u.test(each.text) && (at === 0 || at === texts.length - 1),
      );
    })
    .map((frame) => frame.t);
}

/**
 * Words whose place moves more than `JUMP_PX` between two frames and more than `CUT` times as far
 * as between the two frames before. Every place moves over `enter`, so a long move covers many
 * pixels a frame; what no eased move does is start at full speed. A text that shows more than once,
 * such as a separator, is matched to its nearest copy, and only while as many copies show in all
 * three frames: a copy that just came into view did not move.
 */
function jumps(frames) {
  const shown = frames.map((frame) => frame.texts.filter((each) => each.opacity > 0.5));
  const copies = (list, text) => list.filter((each) => each.text === text).length;
  // How far a text at `left` moved from the frame `at`, or null where its copies differ.
  const movedFrom = (at, text, left, count) =>
    at < 0 || copies(shown[at], text) !== count
      ? null
      : Math.min(
          ...shown[at]
            .filter((each) => each.text === text)
            .map((each) => Math.abs(each.left - left)),
        );
  const found = [];
  for (let at = 1; at < frames.length; at += 1)
    for (const text of shown[at]) {
      const count = copies(shown[at], text.text);
      const moved = movedFrom(at - 1, text.text, text.left, count);
      if (moved === null || moved <= JUMP_PX) continue;
      // The same copy one frame earlier: where it stood before the move into this frame.
      const before = shown[at - 1]
        .filter((each) => each.text === text.text)
        .reduce((near, each) =>
          Math.abs(each.left - text.left) < Math.abs(near.left - text.left) ? each : near,
        );
      const earlier = movedFrom(at - 2, text.text, before.left, count) ?? 0;
      if (moved > CUT * earlier) found.push(`${text.text}@${frames[at].t}`);
    }
  return found;
}

/**
 * Words that show and still move more than half a pixel between two frames that both come a frame
 * after `settlesBy`: every place ends its move at `enter` (ADE motion, "Working status").
 */
function lateMoves(frames, settlesBy) {
  const found = [];
  for (let at = 1; at < frames.length; at += 1) {
    if (frames[at - 1].t <= settlesBy + FRAME_MS) continue;
    const before = frames[at - 1].texts.filter((each) => each.opacity > 0.05);
    for (const text of frames[at].texts.filter((each) => each.opacity > 0.05)) {
      const moved = before
        .filter((each) => each.text === text.text)
        .map((each) => Math.abs(each.left - text.left));
      if (moved.length > 0 && Math.min(...moved) > 0.5) found.push(`${text.text}@${frames[at].t}`);
    }
  }
  return found;
}

/**
 * The times of frames in which both the words a scene starts with and the words it ends with show
 * less than 0.05: the place of a clause that changes stands empty between its old words and its new
 * ones. Words cross on one clock (ADE motion, "Working status"), so no such frame should come; until
 * pli_e4f8928f lands, `Clauses` still changes words in two halves, and a scene that shows the gap
 * names that record in `hollowUntil`. A text counts at its most visible copy.
 */
export function hollows(frames) {
  const whole = (frame) =>
    new Set(frame.texts.filter((each) => each.opacity > 0.9).map((each) => each.text));
  const first = whole(frames[0]);
  const last = whole(frames.at(-1));
  const gone = [...first].filter((text) => !last.has(text));
  const come = [...last].filter((text) => !first.has(text));
  if (gone.length === 0 || come.length === 0) return [];
  const texts = [...gone, ...come];
  const most = (frame, text) =>
    Math.max(0, ...frame.texts.filter((each) => each.text === text).map((each) => each.opacity));
  return frames
    .filter((frame) => texts.every((text) => most(frame, text) < 0.05))
    .map((frame) => frame.t);
}

/** The findings of a verdict, one line each, or none when the frames show nothing wrong. */
export const findingsOf = (verdict) =>
  Object.entries(verdict).flatMap(([kind, times]) =>
    times.length === 0 ? [] : [`${kind} at ${times.join(", ")}`],
  );
