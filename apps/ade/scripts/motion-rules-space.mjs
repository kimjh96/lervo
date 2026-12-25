// Rule 4 of the six motion rules, the one for space (ADE motion, "Space"), as a check on frames:
// sizes and positions move, never jump, and what a scene pairs moves, rests, and centers together.
// The other rules and the frame format are in `motion-rules.mjs`.

import { fixed } from "./frame-opacity.mjs";

/** How far a box may move in a frame without motion, in pixels: below what a person sees. */
export const STILL_PX = 1.5;

/**
 * How far, as a share of its range, a probe may run from the pair it follows. Two moves on one
 * clock differ by under 0.01; the same move on a linear easing instead of the fade easing differs
 * by up to 0.09 (pli_15a486e7).
 */
const FOLLOWING = 0.03;

/** The value of a probe such as `signs.w` in a frame: a box's x, y, width, or height. */
export const measure = (frame, probe) => {
  const [name, side] = probe.split(".");
  const box = frame.boxes[name];
  return box === undefined ? 0 : box["xywh".indexOf(side)];
};

/**
 * Rule 4: a size or a position never moves more than half its whole change within one frame, and
 * nothing moves in a frame where an element joins or leaves the place, since a space that moves
 * starts from where it stood and ends where its element leaves. The whole change is from the first
 * frame to the last, or, for a space that closes and opens again to where it started, the range
 * it covers. A scene's mount is not a move. What a scene names `held` sits beside a place whose
 * space is held, and never moves at all, and an icon it names `centered` stays in its control's
 * middle. A probe a scene pairs in `rests` ends level with its pair once the place settles, one
 * it names in `settles` ends at the size it gives, and one it pairs in `follows` moves through its
 * range on its pair's clock.
 */
export function sizesMove(all, scene) {
  // A mount paints its space at once (rule 5); what follows it moves.
  const frames = scene.mount === undefined ? all : all.filter((frame) => frame.t > scene.mount);
  // Content that came back rests where it stands without motion: a value its leaving held and
  // never let go kept a row low after its room returned (Bora, pli_65b9760e).
  const last = all.at(-1);
  for (const [probe, pair] of scene.rests ?? []) {
    if ([probe, pair].some((each) => last.boxes[each.split(".")[0]] === undefined))
      return `${probe} or ${pair} is missing at ${last.t} ms, so nothing was measured`;
    const off = measure(last, probe) - measure(last, pair);
    if (Math.abs(off) > 0.25) return `${probe} rests ${fixed(off)} px from ${pair} at ${last.t} ms`;
  }
  // A probe a scene names in `settles` ends at the size it names, such as a mark's cut at the
  // radius of the mark beside it and its strong border, so a cut that only moves smoothly to the
  // wrong size fails too (Orin, pli_98042205).
  for (const [probe, size] of scene.settles ?? []) {
    if (last.boxes[probe.split(".")[0]] === undefined)
      return `${probe} is missing at ${last.t} ms, so nothing was measured`;
    const value = measure(last, probe);
    if (Math.abs(value - size) > 0.25)
      return `${probe} rests at ${fixed(value)} px at ${last.t} ms, not at ${fixed(size)} px`;
  }
  // An icon a scene names `centered` keeps its middle on its control's in every frame, through
  // each swap, to within a quarter of a pixel.
  for (const [inner, outer] of scene.centered ?? []) {
    const off = (frame) => {
      const [a, b] = [frame.boxes[inner], frame.boxes[outer]];
      if (a === undefined || b === undefined) return null;
      return [a[0] + a[2] / 2 - b[0] - b[2] / 2, a[1] + a[3] / 2 - b[1] - b[3] / 2];
    };
    if (!frames.some((frame) => off(frame) !== null))
      return `no frame holds ${inner} inside ${outer}, so nothing was measured`;
    for (const frame of frames) {
      const [x, y] = off(frame) ?? [0, 0];
      if (Math.abs(x) > 0.25 || Math.abs(y) > 0.25)
        return `${inner} sits ${fixed(x)}, ${fixed(y)} px from the middle of ${outer} at ${frame.t} ms`;
    }
  }
  // A probe a scene pairs in `follows` moves on its pair's clock: in every frame it has come as far
  // through its range as its pair has, so a mark's cut never opens ahead of the place beside it, as
  // a reversed transition's shortened clock once did (pli_15a486e7). One that never moves measured
  // nothing.
  for (const [probe, pair] of scene.follows ?? []) {
    const shares = [probe, pair].map((each) => {
      const values = frames.map((frame) => measure(frame, each));
      const [low, high] = [Math.min(...values), Math.max(...values)];
      return high - low > STILL_PX ? values.map((value) => (value - low) / (high - low)) : null;
    });
    if (shares.includes(null))
      return `${shares[0] === null ? probe : pair} never moves, so nothing was measured`;
    const off = frames.findIndex(
      (_, index) => Math.abs(shares[0][index] - shares[1][index]) > FOLLOWING,
    );
    if (off >= 0)
      return `at ${frames[off].t} ms ${probe} has come ${fixed(shares[0][off])} of its way and ${pair} ${fixed(shares[1][off])}`;
  }
  // A place whose space is held, such as the reply card's button place, never moves what is beside
  // it: those probes keep their first frame's value while the place's content comes and goes.
  for (const probe of scene.held ?? []) {
    const first = measure(frames[0], probe);
    const moved = frames.find((frame) => Math.abs(measure(frame, probe) - first) > STILL_PX);
    if (moved !== undefined)
      return `${probe} moves from ${fixed(first)} to ${fixed(measure(moved, probe))} px at ${moved.t} ms, beside a held place`;
  }
  for (const probe of scene.probes ?? []) {
    const values = frames.map((frame) => measure(frame, probe));
    const net = Math.abs(values.at(-1) - values[0]);
    const whole = net > STILL_PX ? net : Math.max(...values) - Math.min(...values);
    // A space that changes once moves only between its old size and its new: it never closes on
    // the way and opens again.
    if (scene.once === true) {
      const [low, high] = [Math.min(values[0], values.at(-1)), Math.max(values[0], values.at(-1))];
      const out = frames.find(
        (_, index) => values[index] < low - STILL_PX || values[index] > high + STILL_PX,
      );
      if (out !== undefined)
        return `${probe} moves to ${fixed(measure(out, probe))} px at ${out.t} ms, outside its change from ${fixed(values[0])} to ${fixed(values.at(-1))} px`;
    }
    for (let index = 1; index < frames.length; index += 1) {
      const frame = frames[index];
      const step = Math.abs(measure(frame, probe) - measure(frames[index - 1], probe));
      if (step <= STILL_PX) continue;
      if (step > whole / 2)
        return `${probe} moves ${fixed(step)} px of its ${fixed(whole)} px at ${frame.t} ms`;
      if (frame.changes > 0)
        return `${probe} jumps ${fixed(step)} px at ${frame.t} ms, as an element joins or leaves`;
    }
  }
  return null;
}
