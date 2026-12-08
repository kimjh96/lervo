// The six motion rules as checks on frames (ADE motion, "The six motion rules"). A frame is what
// the motion harness read at one virtual time: how visible each named text is, each separator with
// the names beside it, each probe's box, and how many elements joined or left the place. Each rule returns null when the frames keep it,
// or one sentence that names the frame that breaks it.

import { fixed, SHOWS, WHOLE } from "./frame-opacity.mjs";
import { REPOSITORY_ROOT } from "./interface-sources.mjs";
import { strengthChanges } from "./motion-strength.mjs";
import { readTokensSync } from "./token-file.mjs";

/** How long content a person has seen stays, `motion.duration.dwell` (ADE motion, rule 2). */
export const DWELL_MS = Number.parseFloat(
  readTokensSync(REPOSITORY_ROOT, "motion rules").motion.duration.dwell.$value,
);

/** A text that passes in a burst may reach this opacity at most (rule 1). */
const PASSING = 0.5;

/** How far a box may move in a frame without motion, in pixels: below what a person sees. */
const STILL_PX = 1.5;

const shown = (frame) =>
  Object.entries(frame.values)
    .filter(([, opacity]) => opacity > SHOWS)
    .map(([value, opacity]) => `"${value}" ${fixed(opacity)}`)
    .join(", ");

/** Rule 1: a value that a later one replaced before it showed never shows past half. */
function coalesces(frames, scene) {
  for (const value of scene.passing ?? []) {
    const peak = frames.reduce((best, frame) =>
      (frame.values[value] ?? 0) > (best.values[value] ?? 0) ? frame : best,
    );
    if ((peak.values[value] ?? 0) > PASSING)
      return `"${value}", replaced before it showed, reaches ${fixed(peak.values[value])} at ${peak.t} ms`;
  }
  return null;
}

/** Rule 2: content shown whole stays whole for `DWELL_MS`. */
function dwells(frames, scene) {
  const value = scene.seen;
  const whole = frames.find((frame) => (frame.values[value] ?? 0) >= WHOLE);
  if (whole === undefined) return `"${value}" never shows whole`;
  const early = frames.find(
    (frame) =>
      frame.t > whole.t && frame.t < whole.t + DWELL_MS && (frame.values[value] ?? 0) < WHOLE,
  );
  return early === undefined
    ? null
    : `"${value}", whole at ${whole.t} ms, falls to ${fixed(early.values[value] ?? 0)} at ${early.t} ms, before ${whole.t + DWELL_MS} ms`;
}

/** In a place that crosses, the values' opacities sum to within this of 1 in every frame. */
const CROSSING = 0.1;
/** One frame at 60 Hz, in ms. */
const FRAME_MS = 1000 / 60;

/**
 * Rule 3: in a place that changes from one content to another, the old and the new cross on one
 * clock, so their opacities sum to 1 in every frame: the place never empties between them and
 * never shows both whole. A fade that a change cuts off continues from the opacity it had reached
 * instead of jumping. A control's state never fades, and what a change shows at once is whole in
 * its next frame.
 */
function crossesOnOneClock(frames, scene) {
  // What a scene names `steady` reads every state of one control at once, so it crosses nothing.
  // What it names `beside` stands in its own place beside this one, such as a second ring.
  const apart = new Set([...(scene.steady ?? []), ...(scene.beside ?? [])]);
  // What a scene names `together` is one content, a holder and what arrives inside it, so it counts
  // once, by its holder.
  const [holder, ...held] = scene.together ?? [];
  const sumOf = (frame) =>
    Object.entries(frame.values)
      .filter(([value]) => !apart.has(value) && !held.includes(value))
      .reduce((total, [, opacity]) => total + opacity, 0);
  // No place shows its old and its new content both whole, whether it crosses, empties, or fills:
  // a scene without `crosses` once passed two values whole at once (Bora, pli_ef1f16ab).
  const both = frames.find((frame) => sumOf(frame) > 1 + CROSSING);
  if (both !== undefined)
    return `at ${both.t} ms the place shows ${shown(both)}, more than one content whole`;
  // A place that crosses also never empties between them.
  if (scene.crosses === true)
    for (const frame of frames) {
      const sum = sumOf(frame);
      if (sum < 1 - CROSSING)
        return `at ${frame.t} ms the place's values sum to ${fixed(sum)}, not 1: ${shown(frame) || "nothing shows"}`;
    }
  // A place that arrives or leaves with its holder shows the holder's opacity in every frame: it
  // never fades again on its own clock inside the holder's fade. Content that `joins` the holder
  // later does so from the second frame after it comes, the first that can paint it.
  const joined = frames.filter((frame) => frame.t > (scene.joins ?? -Infinity) + 2 * FRAME_MS);
  for (const value of held)
    for (const frame of joined) {
      const [own, its] = [frame.values[value] ?? 0, frame.values[holder] ?? 0];
      if (Math.abs(own - its) > SHOWS)
        return `at ${frame.t} ms "${value}" shows ${fixed(own)} inside "${holder}" at ${fixed(its)}`;
    }
  // A control's state, such as the reply card's send or stop icon, changes in one frame: what a
  // scene names `steady` shows whole in every frame.
  for (const value of scene.steady ?? []) {
    const faint = frames.find((frame) => (frame.values[value] ?? 0) < WHOLE);
    if (faint !== undefined)
      return `${value} shows ${fixed(faint.values[value] ?? 0)} at ${faint.t} ms, where a control's state changes in one frame`;
  }
  // What a change shows at once, such as a cleared field's placeholder or the stop icon that
  // deleting the last letter brings back, is whole in the frame after the change.
  for (const now of [scene.atOnce ?? []].flat()) {
    const next = frames.find((frame) => frame.t > now.at);
    if (next === undefined || (next.values[now.value] ?? 0) < WHOLE)
      return `"${now.value}" shows ${fixed(next?.values[now.value] ?? 0)} at ${next?.t} ms, the frame after the change at ${now.at} ms`;
  }
  // A change the person makes starts the old content's leaving in the next frame.
  const answer = scene.answers;
  if (answer !== undefined) {
    const late = frames.find(
      (frame) =>
        frame.t >= answer.at + 2 * 16 &&
        frame.t <= answer.at + 4 * 16 &&
        (frame.values[answer.value] ?? 0) >= WHOLE,
    );
    if (late !== undefined)
      return `"${answer.value}" still shows whole at ${late.t} ms, after the change at ${answer.at} ms`;
  }
  const back = scene.returns;
  if (back !== undefined) {
    const failure = turnsOnItsSpace(frames, back);
    if (failure !== null) return failure;
  }
  const step = strengthChanges(frames, scene);
  if (step !== null) return step;
  const cut = scene.interrupted;
  if (cut === undefined) return null;
  const before = frames.filter((frame) => frame.t < cut.at).at(-1);
  const reached = before?.values[cut.value] ?? 0;
  const jump = frames.find(
    (frame) => frame.t >= cut.at && (frame.values[cut.value] ?? 0) > reached + 0.1,
  );
  return jump === undefined
    ? null
    : `"${cut.value}" had reached ${fixed(reached)} when cut off at ${cut.at} ms, then shows ${fixed(jump.values[cut.value])} at ${jump.t} ms`;
}

/**
 * How far, as a share of its range, a probe may run from the pair it follows. Two moves on one
 * clock differ by under 0.01; the same move on a linear easing instead of the fade easing differs
 * by up to 0.09 (pli_15a486e7).
 */
const FOLLOWING = 0.03;

/** How far, as a share of the way, content that comes back may run from its space. */
const RETURNING = 0.1;

/**
 * Rule 3, for content that comes back while it leaves: it turns around from the opacity on screen
 * on the clock its space reopens on. From the change on, it has come as far back toward whole as
 * its space has toward its size, both from where they stood the frame before, so it never flashes
 * whole, never falls further, never ends whole ahead of its space, and is whole at the end (Orin,
 * pli_81911251).
 */
function turnsOnItsSpace(frames, back) {
  const before = frames.filter((frame) => frame.t < back.at).at(-1);
  const after = frames.filter((frame) => frame.t >= back.at);
  const from = before?.values[back.value] ?? 0;
  const size = before === undefined ? 0 : measure(before, back.probe);
  const end = measure(frames.at(-1), back.probe);
  if (from >= WHOLE || Math.abs(end - size) <= STILL_PX)
    return `"${back.value}" at ${fixed(from)} and ${back.probe} at ${fixed(size)} px before ${back.at} ms leave nothing to come back, so nothing was measured`;
  for (const frame of after) {
    const seen = ((frame.values[back.value] ?? 0) - from) / (1 - from);
    const opened = (measure(frame, back.probe) - size) / (end - size);
    if (Math.abs(seen - opened) > RETURNING)
      return `at ${frame.t} ms "${back.value}" has come ${fixed(seen)} of the way back from ${fixed(from)}, and its space ${fixed(opened)}`;
  }
  const last = frames.at(-1).values[back.value] ?? 0;
  return last >= WHOLE ? null : `"${back.value}" ends at ${fixed(last)}, not whole`;
}

/** The value of a probe such as `signs.w` in a frame: a box's x, y, width, or height. */
const measure = (frame, probe) => {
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
 * middle. A probe a scene pairs in `rests` ends level with its pair once the place settles, and
 * one it pairs in `follows` moves through its range on its pair's clock.
 */
function sizesMove(all, scene) {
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

/**
 * Rule 5: the first paint is final. From the first frame that shows the mounted content until the
 * scene's next change, nothing moves, by a jump or by an animation that corrects it. What a later
 * change brings is a live arrival, which rule 4 judges.
 */
function paintsOnce(frames, scene) {
  const probes = scene.probes ?? [];
  const next = Math.min(...scene.events.map(([at]) => at).filter((at) => at > scene.mount));
  const painted = frames.findIndex(
    (frame) => frame.t >= scene.mount && probes.some((probe) => measure(frame, probe) > 0),
  );
  if (painted < 0) return `nothing paints after the mount at ${scene.mount} ms`;
  for (let index = painted + 1; index < frames.length && frames[index].t < next; index += 1)
    for (const probe of probes) {
      const step = measure(frames[index], probe) - measure(frames[index - 1], probe);
      if (Math.abs(step) > 0.5)
        return `${probe} moves ${fixed(step)} px at ${frames[index].t} ms, after the first paint at ${frames[painted].t} ms`;
    }
  return null;
}

/**
 * Rule 6: a separator leaves at the opacity of its leaving name, a leaving item keeps its width
 * while it shows, a separator that stays rests against the name before it, a separator never shows
 * more than the most
 * visible name on each side of it, and once the place settles, the names that stay keep exactly one
 * whole separator between each two of them.
 */
function separatorsFollow(frames, scene) {
  // A separator that fades leaves at the opacity of the name it belongs to, the fainter one beside
  // it, so it never fades on its own ahead of its name or after it (Mira, 2026-12-06).
  for (const frame of frames)
    for (const separator of frame.separators)
      if (separator.opacity < WHOLE && Math.abs(separator.opacity - separator.beside) > SHOWS)
        return `at ${frame.t} ms a separator's opacity is ${fixed(separator.opacity)} beside a leaving name at ${fixed(separator.beside)}`;
  // An item that leaves a line of text keeps its width while it still shows, so its place never
  // clips words that show nor sets the names beside it against each other (Mira, 2026-12-06). A
  // scene that names the leaving item but never finds it measured nothing (Orin, pli_fa80f428).
  if (scene.reading?.leaving !== undefined && !frames.some((frame) => frame.leaving != null))
    return `no frame holds the leaving item ${scene.reading.leaving}, so nothing was measured`;
  for (let index = 1; index < frames.length; index += 1) {
    const [before, now] = [frames[index - 1].leaving, frames[index].leaving];
    if (before == null || now == null || before.opacity <= SHOWS) continue;
    if (now.width < before.width - 0.5)
      return `at ${frames[index].t} ms a leaving item narrows ${fixed(before.width - now.width)} px while it shows ${fixed(before.opacity)}`;
  }
  // A comma that stays rests against the words of the name before it; one that stands whole after
  // a name that has gone floats at the start of a closing gap (", Cleo").
  for (const frame of frames)
    for (const separator of frame.separators)
      if (
        separator.opacity >= WHOLE &&
        separator.previous !== undefined &&
        separator.previous < SHOWS
      )
        return `at ${frame.t} ms a whole separator follows a name showing ${fixed(separator.previous)}`;
  let worst = null;
  for (const frame of frames)
    for (const separator of frame.separators) {
      const alone = separator.at - Math.min(separator.before, separator.after);
      if (separator.at > SHOWS && alone > SHOWS && (worst === null || alone > worst.alone))
        worst = { frame, separator, alone };
    }
  if (worst !== null)
    return `at ${worst.frame.t} ms a separator shows ${fixed(worst.separator.at)} beside names showing ${fixed(worst.separator.before)} and ${fixed(worst.separator.after)}`;
  const last = frames.at(-1);
  const kept = last.separators.filter((separator) => separator.at >= WHOLE).length;
  const needed = Math.max(0, (last.whole ?? 0) - 1);
  return kept === needed
    ? null
    : `at ${last.t} ms ${last.whole} names show with ${kept} separators between them, not ${needed}`;
}

export const RULES = {
  1: coalesces,
  2: dwells,
  3: crossesOnOneClock,
  4: sizesMove,
  5: paintsOnce,
  6: separatorsFollow,
};

/**
 * A probe the frames do not hold: one whose element is missing from a frame after the scene's
 * mount, or from any frame of a scene without one. A missing box measured as 0 would hold still,
 * so a scene that probes nothing would pass (Orin, pli_c222a814; owner rule rule_71ba2fb3).
 */
function missingProbe(frames, scene) {
  const read =
    scene.mount === undefined ? frames : frames.filter((frame) => frame.t >= scene.mount);
  for (const probe of scene.probes ?? []) {
    const [name] = probe.split(".");
    const frame = read.find((each) => each.boxes[name] === undefined);
    if (frame !== undefined) return `${probe} is missing at ${frame.t} ms, so nothing was measured`;
  }
  return null;
}

/**
 * Each of a scene's rules that its frames break, with the sentence that says where. A probe the
 * frames do not hold breaks every rule of the scene, since none of them was checked.
 */
export function brokenRules(frames, scene) {
  const missing = missingProbe(frames, scene);
  if (missing !== null) return scene.rules.map((rule) => ({ rule, failure: missing }));
  return scene.rules
    .map((rule) => ({ rule, failure: RULES[rule](frames, scene) }))
    .filter((result) => result.failure !== null);
}

/**
 * Compares what failed with the baseline of known failures, `scene:rule` keys. A failure the
 * baseline lacks is new; a baseline entry that passed is fixed and must leave the baseline, so the
 * baseline only shrinks. Returns the problems, one sentence each.
 */
export function againstBaseline(failed, baseline, known) {
  const problems = [];
  for (const key of failed)
    if (!baseline.includes(key)) problems.push(`${key} fails and is not in the baseline`);
  for (const key of baseline)
    if (!known.includes(key)) problems.push(`${key} in the baseline names no scene and rule`);
    else if (!failed.includes(key)) problems.push(`${key} passes now; remove it from the baseline`);
  return problems;
}
