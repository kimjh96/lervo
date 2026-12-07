// The status line's frame judge (Lervo ADE rooms, "The working line"), ported from the mockup the
// owner confirmed on 2026-12-06. `check-status-line.mjs` reads a scene's 16 ms frames and fails on
// anything it finds.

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
 * as a working clause's sweep that stopped (`stalled`), and an animation a change started that ended
 * and still holds the line through its last frames (`leftover`), which would pin a place's width or
 * a word's opacity after the change. Where the scene says when its places settle, it also finds
 * words that still move a frame after that (`late`), and where it says each sentence's tone, a ring
 * in another tone than the words that show (`tone`). Each lists the times it happens, the texts as
 * `text@ms`.
 */
export function judge(frames, settlesBy, tones) {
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
    tone: tones === undefined ? [] : wrongTones(frames, tones),
  };
}

/**
 * Frames whose ring shows in another tone than the sentence that shows, by `tones`: the ring takes
 * the tone of the words a person reads, so it changes as the new words come in (ADE motion,
 * "Working status"). A sentence shows above 0.5 at its most visible copy; a frame where none does,
 * or where two of different tones do, says nothing about the ring.
 */
function wrongTones(frames, tones) {
  const found = [];
  for (const frame of frames) {
    if (frame.ring === null || !frame.ring.shown) continue;
    const showing = Object.entries(tones).filter(([text]) =>
      frame.texts.some((each) => each.text === text && each.opacity > 0.5),
    );
    const expected = new Set(showing.map(([, tone]) => tone));
    if (expected.size !== 1) continue;
    const [text, tone] = showing[0];
    if (frame.ring.tone !== tone) found.push(`${frame.ring.tone} beside ${text}@${frame.t}`);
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
 * The times of frames in which no word shows at 0.05 or more, between a frame and a later one that
 * both show words at 0.5 or more, in the sentence's clauses as a whole or in one clause's place:
 * the words go before the words that come for them show, so the sentence or a clause stands empty.
 * A separator kept whole beside a changing clause is not its words. Words cross on one clock (ADE
 * motion, "Working status"), so no such frame should come; until pli_e4f8928f lands, `Clauses`
 * still changes words in two halves, and a scene that shows the gap names that record in
 * `hollowUntil`.
 */
export function hollows(frames) {
  const keys = new Set(frames.flatMap((frame) => frame.texts.map((each) => each.clause)));
  keys.delete(null);
  const gaps = (inside) => {
    const words = frames.map((frame) =>
      Math.max(
        0,
        ...frame.texts
          .filter((each) => inside(each.clause) && !SEPARATOR.test(each.text))
          .map((each) => each.opacity),
      ),
    );
    const first = words.findIndex((opacity) => opacity >= 0.5);
    const last = words.findLastIndex((opacity) => opacity >= 0.5);
    return frames.filter((frame, at) => at > first && at < last && words[at] < 0.05);
  };
  const hollow = new Set([
    ...gaps((clause) => clause !== null),
    ...[...keys].flatMap((key) => gaps((clause) => clause === key)),
  ]);
  return frames.filter((frame) => hollow.has(frame)).map((frame) => frame.t);
}

/** The findings of a verdict, one line each, or none when the frames show nothing wrong. */
export const findingsOf = (verdict) =>
  Object.entries(verdict).flatMap(([kind, times]) =>
    times.length === 0 ? [] : [`${kind} at ${times.join(", ")}`],
  );
