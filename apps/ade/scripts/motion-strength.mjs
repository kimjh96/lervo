// Rule 3's checks on a value whose strength changes over time, such as a status ring (ADE motion,
// "The six motion rules" and "Working status"): it is never cut, it moves straight to the strength
// it rests at and arrives on its token's time, it leaves at the strength it had, and it breathes in
// step with every other breath.

import { isCut } from "./frame-cut.mjs";
import { fixed, SHOWS, WHOLE } from "./frame-opacity.mjs";

/**
 * Part of rule 3: what a scene names `continuous`, such as a status ring, changes its strength over
 * time and is never cut to a new one in a frame, whatever change comes in the middle of its motion.
 * A change that comes while it shows whole or not at all tests no cut, so it fails.
 */
function changesOverTime(frames, scene) {
  // Only a scene that names what is continuous has a change to read it at.
  const continuous = scene.continuous ?? [];
  if (continuous.length === 0) return null;
  const change = Math.min(...scene.events.map(([at]) => at));
  for (const value of continuous) {
    const reached = frames.filter((frame) => frame.t < change).at(-1)?.values[value] ?? 0;
    if (reached <= SHOWS || reached >= WHOLE)
      return `${value} shows ${fixed(reached)} when the change comes at ${change} ms, not in the middle of a motion, so no cut was tested`;
    const at = (index) => frames[index].values[value] ?? 0;
    // The first frame read has no change before it, so a cut there counts against none.
    for (let index = 1; index < frames.length; index += 1) {
      const step = Math.abs(at(index) - at(index - 1));
      const earlier = index < 2 ? 0 : Math.abs(at(index - 1) - at(index - 2));
      if (isCut(step, earlier))
        return `${value} goes from ${fixed(at(index - 1))} to ${fixed(at(index))} at ${frames[index].t} ms after a change of ${fixed(earlier)}, a cut`;
    }
  }
  return null;
}

/** How far a value at rest may move against its way, below what a person sees. */
const REST_STEP = 0.005;

/** How far a fade's share of what it showed may differ from another's, below what a person sees. */
const SHARE_STEP = 0.01;

/**
 * Part of rule 3: what a scene names in `rests`, such as a ring whose state stops, moves one way
 * only from `from` to `until`, straight to its new strength, and plays no endless animation, such
 * as a breath that runs where nothing shows it. It never falls back from the farthest it reached by
 * more than a person sees, however slowly, and with `to` and `by`, it stands at `to` from `by` on,
 * so a motion slower than its token fails too.
 */
function restsStraight(frames, scene) {
  for (const rest of scene.rests ?? []) {
    const until = rest.until ?? Number.POSITIVE_INFINITY;
    const read = frames.filter((frame) => frame.t >= rest.from && frame.t < until);
    if (read.length === 0)
      return `${rest.value} is never read from ${rest.from} ms, so its rest was not tested`;
    const loop = read.find((frame) => frame.loops.includes(rest.value));
    if (loop !== undefined)
      return `${rest.value} plays an endless animation at ${loop.t} ms, after it stopped at ${rest.from} ms`;
    const at = (frame) => frame.values[rest.value] ?? 0;
    const end = rest.to ?? at(read.at(-1));
    const way = Math.sign(end - at(read[0]));
    // How far along its way each frame is, against the farthest any frame before it came, so a
    // fall back spread over many frames counts whole.
    let farthest = read[0];
    for (const frame of read) {
      if ((at(frame) - at(farthest)) * way > 0) farthest = frame;
      if ((at(farthest) - at(frame)) * way > REST_STEP)
        return `${rest.value} goes back from ${fixed(at(farthest))} at ${farthest.t} ms to ${fixed(at(frame))} at ${frame.t} ms, against its way to ${fixed(end)}`;
    }
    if (rest.to === undefined) continue;
    const late = read.find(
      (frame) => frame.t >= rest.by && Math.abs(at(frame) - rest.to) > REST_STEP,
    );
    if (late !== undefined)
      return `${rest.value} shows ${fixed(at(late))} at ${late.t} ms, not yet the ${fixed(rest.to)} it rests at by ${rest.by} ms`;
    if (read.at(-1).t < rest.by)
      return `${rest.value} is read only until ${read.at(-1).t} ms, before ${rest.by} ms, so its rest was not tested`;
  }
  return null;
}

/**
 * Part of rule 3: what a scene names in `leavesAs` leaves at the strength it had, as a ring does:
 * from `from` on, it keeps the same share of what it showed as `as`, which only fades, keeps of
 * its own. A ring that moved its strength while it went would hold or sink apart from it.
 */
function leavesAsItWas(frames, scene) {
  const leave = scene.leavesAs;
  if (leave === undefined) return null;
  const before = frames.filter((frame) => frame.t < leave.from).at(-1);
  const share = (frame, value) => (frame.values[value] ?? 0) / (before?.values[value] ?? 0);
  if (!(share(before, leave.value) > 0 && share(before, leave.as) > 0))
    return `${leave.value} or ${leave.as} shows nothing before ${leave.from} ms, so no leaving was tested`;
  const apart = frames.find(
    (frame) =>
      frame.t >= leave.from &&
      Math.abs(share(frame, leave.value) - share(frame, leave.as)) > SHARE_STEP,
  );
  return apart === undefined
    ? null
    : `${leave.value} keeps ${fixed(share(apart, leave.value))} of what it showed at ${apart.t} ms, and ${leave.as}, which only fades, ${fixed(share(apart, leave.as))}`;
}

/**
 * Part of rule 3: what a scene names in `inStep` breathes in step with what it names `with`: from
 * `from` on, each frame shows it within a frame of the other, no farther apart than the other moves
 * between its neighboring frames, so a breath that started later on a clock of its own fails. A
 * scene names one such pair or a list of them, such as two rings that start together.
 */
function breathesInStep(frames, scene) {
  for (const step of [scene.inStep ?? []].flat()) {
    const apart = stepApart(frames, step);
    if (apart !== null) return apart;
  }
  return null;
}

/** Where `step.value` first breathes more than a frame apart from `step.with`, or null. */
function stepApart(frames, step) {
  const at = (index, value) => frames[index].values[step[value]] ?? 0;
  const read = frames.map((frame, index) => index).filter((index) => frames[index].t >= step.from);
  if (read.length === 0)
    return `${step.value} is never read from ${step.from} ms, so no step was tested`;
  for (const index of read) {
    const near = Math.max(
      ...[index - 1, index + 1]
        .filter((other) => other >= 0 && other < frames.length)
        .map((other) => Math.abs(at(other, "with") - at(index, "with"))),
    );
    const apart = Math.abs(at(index, "value") - at(index, "with"));
    if (apart > near + REST_STEP)
      return `${step.value} shows ${fixed(at(index, "value"))} at ${frames[index].t} ms and ${step.with}, which breathed first, ${fixed(at(index, "with"))}: more than a frame apart`;
  }
  return null;
}

/** The first of rule 3's strength checks that a scene breaks, as one sentence, or null. */
export function strengthChanges(frames, scene) {
  return (
    changesOverTime(frames, scene) ??
    restsStraight(frames, scene) ??
    leavesAsItWas(frames, scene) ??
    breathesInStep(frames, scene)
  );
}
