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
/** A separator between clauses, as the line draws it. */
const SEPARATOR = /^[,·]$/u;
/** The time between two frames the check reads. */
const FRAME_MS = 16;

/** The dot stays still: its place may move at most this far between two frames. */
const DOT_MOVE_PX = 0.5;

/**
 * An ended animation that still holds the line in this many last frames was left behind: a host that
 * hears a fade end three frames late keeps it that long before the next half cancels it.
 */
const REST_FRAMES = 6;
/** The opacity under which nothing counts as seen. */
const SEEN = 0.05;
/** The frames a dot has to come from or go to nothing: `change`, 120 ms, and half as long again. */
const DOT_FRAMES = 12;

/**
 * What a person would see go wrong on the line: a frame with nothing on it between two that both
 * say something (`empty`), a text that dims and comes back while it stays the same (`blink`), two
 * contents of one place at once (`overlap`), a separator with no words beside it (`orphan`),
 * words whose place moves at once instead of easing (`jump`), words whose animation does not run,
 * as a working clause's sweep that stopped (`stalled`), an animation a change started that ended
 * and still holds the line through its last frames (`leftover`), which would pin a place's width or
 * a word's opacity after the change, and a dot that pops (`pop`). Where the scene says when its
 * places settle, it also finds words that still move a frame after that (`late`), and where it says
 * each sentence's tone, a dot in a tone no words on the line have (`tone`). Each lists the times it
 * happens, the texts as `text@ms`.
 */
export function judge(frames, settlesBy, tones) {
  const inks = frames.map((frame) => frame.ink);
  // Nothing on the line between two frames that both say something: the line folded and opened.
  const first = inks.findIndex((ink) => ink > 0.5);
  const last = inks.findLastIndex((ink) => ink > 0.5);
  const empty = frames
    .filter((frame, at) => at > first && at < last && frame.ink < SEEN)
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
    tone: tones === undefined ? [] : wrongTones(frames, tones),
  };
}

/**
 * The state dot changing in a way the eye catches (owner, 2026-12-07): gone while the line says
 * something its tone is not `none` for (`gone@ms`), still seen DOT_FRAMES after its tone became
 * `none` (`stays@ms`), moved while it stays (`moved@ms`), its own opacity cut in one frame, as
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
    // Its tone just now, long enough for a dot to have come or gone since.
    const lately = frames.slice(Math.max(0, at - DOT_FRAMES), at + 1).map((each) => each.dot?.tone);
    if (said(frame) && (dot === null || (dot.seen < SEEN && !lately.includes("none"))))
      found.push(`gone@${frame.t}`);
    if (dot !== null && dot.seen > SEEN && lately.every((tone) => tone === "none"))
      found.push(`stays@${frame.t}`);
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
        (each, at) => SEPARATOR.test(each.text) && (at === 0 || at === texts.length - 1),
      );
    })
    .map((frame) => frame.t);
}

/**
 * Words whose place moves more than `JUMP_PX` between two frames and more than `CUT` times as far
 * as between the two frames before. Every place moves over `enter`, so a long move covers many
 * pixels a frame; what no eased move does is start at full speed. A text that shows more than once,
 * such as a separator, is matched to its nearest copy, and only while as many copies show in both
 * frames: a copy that just came into view did not move. How far it moved the frame before counts
 * however faint it was then, since words fade in while their place moves (ADE motion, "Working
 * status"), and only words nowhere on the line then count as still.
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
      const earlier = Math.min(
        ...(frames[at - 2]?.texts ?? [])
          .filter((each) => each.text === text.text)
          .map((each) => Math.abs(each.left - before.left)),
      );
      if (moved > CUT * (Number.isFinite(earlier) ? earlier : 0))
        found.push(`${text.text}@${frames[at].t}`);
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
    const before = frames[at - 1].texts.filter((each) => each.opacity > SEEN);
    for (const text of frames[at].texts.filter((each) => each.opacity > SEEN)) {
      const moved = before
        .filter((each) => each.text === text.text)
        .map((each) => Math.abs(each.left - text.left));
      if (moved.length > 0 && Math.min(...moved) > 0.5) found.push(`${text.text}@${frames[at].t}`);
    }
  }
  return found;
}

/**
 * The times of frames in which no word shows at 0.05 or more, between a frame and a later one that
 * both show words at 0.5 or more, in the sentence's clauses as a whole or in one clause's place:
 * the words go before the words that come for them show, so the sentence or a clause stands empty.
 * A separator kept whole beside a changing clause is not its words. A clause's place counts only
 * while it is on the line, so a clause that leaves and comes back later stood nowhere between. A
 * frame's `places` names the places open on the line, more than a pixel wide, so a place that stays
 * open while its old words went and its new have not come counts as empty; a frame without it
 * counts a place as open while words show in it.
 * Words cross in one place on one clock (ADE motion, "Working status"), so no such frame may come.
 */
export function hollows(frames) {
  const keys = new Set([
    ...frames.flatMap((frame) => frame.texts.map((each) => each.clause)),
    ...frames.flatMap((frame) => frame.places ?? []),
  ]);
  keys.delete(null);
  // The most a frame shows of the words `inside` takes, 0 in an open place with none, or null
  // where the place `key` names is not on the line.
  const wordsOf = (inside, key) =>
    frames.map((frame) => {
      const words = frame.texts.filter((each) => inside(each.clause) && !SEPARATOR.test(each.text));
      if (words.length > 0) return Math.max(...words.map((each) => each.opacity));
      return key !== undefined && frame.places?.includes(key) === true ? 0 : null;
    });
  // The frames with no words at 0.05 between two with words at 0.5, in each stretch on the line.
  const gaps = (words, whole) => {
    const found = [];
    for (let start = 0; start < words.length;) {
      let end = start;
      while (end < words.length && (whole || words[end] !== null)) end += 1;
      const run = words.slice(start, end).map((opacity) => opacity ?? 0);
      const first = run.findIndex((opacity) => opacity >= 0.5);
      const last = run.findLastIndex((opacity) => opacity >= 0.5);
      for (let at = first + 1; first >= 0 && at < last; at += 1)
        if (run[at] < SEEN) found.push(frames[start + at]);
      start = Math.max(end, start + 1);
    }
    return found;
  };
  const hollow = new Set([
    ...gaps(
      wordsOf((clause) => clause !== null),
      true,
    ),
    ...[...keys].flatMap((key) =>
      gaps(
        wordsOf((clause) => clause === key, key),
        false,
      ),
    ),
  ]);
  return frames.filter((frame) => hollow.has(frame)).map((frame) => frame.t);
}

/**
 * The times a text shows at 0.9 or more. Words a record turns away from while they are still under
 * half come back no further: the crossing turns back from them, so they never show whole (ADE
 * motion, "Working status").
 */
export const wholeAt = (frames, text) =>
  frames
    .filter((frame) => frame.texts.some((each) => each.text === text && each.opacity >= 0.9))
    .map((frame) => frame.t);

/** The findings of a verdict, one line each, or none when the frames show nothing wrong. */
export const findingsOf = (verdict) =>
  Object.entries(verdict).flatMap(([kind, times]) =>
    times.length === 0 ? [] : [`${kind} at ${times.join(", ")}`],
  );

/**
 * Frames whose dot shows a tone that none of the scene's sentences on the line has, by `tones`: the
 * dot takes the tone of the words that come in, so it turns as they start to cross in, never beside
 * the words they replace (ADE motion, "Working status"). A sentence counts while it shows, or while
 * it rises into the next frame, since words that come in start from nothing; a frame where none of
 * the scene's sentences counts says nothing about the dot.
 */
function wrongTones(frames, tones) {
  const found = [];
  const opacity = (frame, text) =>
    Math.max(
      0,
      ...(frame?.texts ?? []).filter((each) => each.text === text).map((each) => each.opacity),
    );
  for (const [at, frame] of frames.entries()) {
    const { dot } = frame;
    if (dot === null || dot.seen < SEEN) continue;
    const on = Object.entries(tones).filter(([text]) => {
      const now = opacity(frame, text);
      return now > 0.02 || opacity(frames[at + 1], text) > now;
    });
    if (on.length === 0 || on.some(([, tone]) => tone === dot.tone)) continue;
    found.push(`${dot.tone} beside ${on[0][0]}@${frame.t}`);
  }
  return found;
}
