// The status line's frame judge (Lervo ADE rooms, "The working line"), ported from the mockup the
// owner confirmed on 2026-12-06. `check-status-line.mjs` reads a scene's 16 ms frames and fails on
// anything it finds.

/** A text's place may move at most this far in one 16 ms frame: no move of the motion policy does. */
const JUMP_PX = 12;

/**
 * An ended animation that still holds the line in this many last frames was left behind: a host that
 * hears a fade end three frames late keeps it that long before the next half cancels it.
 */
const REST_FRAMES = 6;

/**
 * What a person would see go wrong on the line: a frame with nothing on it between two that both
 * say something (`empty`), a text that dims and comes back while it stays the same (`blink`), two
 * contents of one place at once (`overlap`), a separator with no words beside it (`orphan`),
 * words whose place moves more than 12 px in 16 ms (`jump`), and words whose animation does not
 * run, as a working clause's sweep that stopped (`stalled`), and an animation a change started that
 * ended and still holds the line through its last frames (`leftover`), which would pin a place's
 * width or a word's opacity after the change. Each lists the times it happens, the texts as `text@ms`.
 */
export function judge(frames) {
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
  };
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
 * Words whose place moves more than `JUMP_PX` between two frames. A text that shows more than once,
 * such as a separator, is matched to its nearest copy, and only while as many copies show in both
 * frames: a copy that just came into view did not move.
 */
function jumps(frames) {
  const found = [];
  for (let at = 1; at < frames.length; at += 1) {
    const before = frames[at - 1].texts.filter((each) => each.opacity > 0.5);
    const now = frames[at].texts.filter((each) => each.opacity > 0.5);
    const copies = (list, text) => list.filter((each) => each.text === text).length;
    for (const text of now) {
      if (copies(before, text.text) !== copies(now, text.text)) continue;
      const moved = before
        .filter((each) => each.text === text.text)
        .map((each) => Math.abs(each.left - text.left));
      if (moved.length > 0 && Math.min(...moved) > JUMP_PX)
        found.push(`${text.text}@${frames[at].t}`);
    }
  }
  return found;
}

/** The findings of a verdict, one line each, or none when the frames show nothing wrong. */
export const findingsOf = (verdict) =>
  Object.entries(verdict).flatMap(([kind, times]) =>
    times.length === 0 ? [] : [`${kind} at ${times.join(", ")}`],
  );
