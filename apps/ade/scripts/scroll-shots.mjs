// Judges the painted frames of a scroll scene (`scroll-scenes.mjs`): where each row was in each
// shot, how far the rows moved between shots, and whether that is what the scene's part allows.
// Everything here is pure; positions are points from the window's top.

/** A move smaller than this is the edge of a half-covered pixel. */
const MOVE_PX = 1;
/** Rows leave more room than this between them only when some are missing. */
const BLANK_PX = 120;
/** Two shots further apart than this skipped frames, so nothing is said about the time between. */
const GAP_MS = 60;
/** The last part of an arrival, in which nothing may move. */
const ARRIVED_MS = 1_000;
/** How long after a wheel step its movement may still be under way. */
const WHEEL_LAG_MS = 120;

/**
 * Each row's edges in a shot. The first row can start above the window and the last can end under
 * the dock, so only the first one's bottom and the last one's top are their own.
 */
export function edges(shot) {
  const named = shot.runs
    .map(([id, top], at) => ({ id, top, bottom: shot.runs[at + 1]?.[1] ?? shot.h }))
    .filter((run) => run.id > 0);
  return new Map(
    named.map((run, at) => [
      run.id,
      {
        top: at === 0 ? null : run.top,
        bottom: at === named.length - 1 ? null : run.bottom,
      },
    ]),
  );
}

const median = (values) => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor((sorted.length - 1) / 2)];
};

/**
 * How far the rows that both shots show moved, down being positive, or null without a common row.
 * Rows above and below one that changes its height move differently; `only` asks about one row.
 */
export function movement(before, after, only) {
  const from = edges(before);
  const moves = [];
  for (const [id, now] of edges(after)) {
    const was = from.get(id);
    if (was === undefined || (only !== undefined && id !== only)) continue;
    if (was.top !== null && now.top !== null) moves.push(now.top - was.top);
    else if (was.bottom !== null && now.bottom !== null) moves.push(now.bottom - was.bottom);
  }
  return moves.length === 0 ? null : median(moves);
}

/** The tallest stretch of the list, from `top` to `bottom`, that names no row. */
export function blank(shot, top, bottom) {
  return Math.max(
    0,
    ...shot.runs.map(([id, from], at) => {
      const to = shot.runs[at + 1]?.[1] ?? shot.h;
      return id > 0 ? 0 : Math.min(to, bottom) - Math.max(from, top);
    }),
  );
}

/** The pixels the wheel had sent at `at`. */
function sentBy(wheel, at) {
  let total = 0;
  for (const [when, sum] of wheel) {
    if (when > at) break;
    total = sum;
  }
  return total;
}

/** The last layout sample at or before `at`; a frame like the one before it was not written. */
function sampleAt(samples, at) {
  let found = samples[0];
  for (const sample of samples) {
    if (sample.at > at) break;
    found = sample;
  }
  return found;
}

const tenth = (value) => Math.round(value * 10) / 10;

/**
 * What the shots show of one part. `verdict` is `kept`, `broken`, `written` for a value held
 * against a documented limit, or `unknown` when the shots cannot tell.
 */
export function judge(part, allShots, samples, wheel) {
  const shots = allShots.filter((shot) => shot.at >= part.from && shot.at <= part.to);
  const seconds = (part.to - part.from) / 1000;
  const read = { scene: part.scene, part: part.part, owes: part.owes, saw: part.saw ?? {} };
  if (shots.length < 2) return { ...read, verdict: "unknown", why: ["no shots"] };
  const moves = [];
  let lost = 0;
  let gaps = 0;
  for (let at = 1; at < shots.length; at += 1) {
    const before = shots[at - 1];
    const after = shots[at];
    if (after.at - before.at > GAP_MS) gaps += 1;
    const px = movement(before, after, part.row);
    if (px === null) lost += 1;
    else if (Math.abs(px) >= MOVE_PX) moves.push({ at: after.at, px });
  }
  const downs = moves.filter((move) => move.px > 0);
  const net = moves.reduce((sum, move) => sum + move.px, 0);
  // Drift is the furthest the rows got from where the part began.
  let place = 0;
  let drift = 0;
  for (const move of moves) {
    place += move.px;
    drift = Math.max(drift, Math.abs(place));
  }
  const blanks = shots.map((shot) => {
    const sample = sampleAt(samples, shot.at);
    return blank(shot, sample?.logTop ?? 0, sample?.dockTop ?? shot.h);
  });
  const numbers = {
    fps: tenth((shots.length - 1) / seconds),
    shots: shots.length,
    moves: moves.length,
    downs: downs.length,
    maxDownPx: tenth(Math.max(0, ...downs.map((move) => move.px))),
    netPx: tenth(net),
    driftPx: tenth(drift),
    lost,
    gaps,
    blankShots: blanks.filter((px) => px > BLANK_PX).length,
    maxBlankPx: tenth(Math.max(0, ...blanks)),
  };
  const why = [];
  if (part.owes === "end" && downs.length > 0)
    why.push(`rows came back down ${String(downs.length)} times`);
  if (part.owes === "still" && drift >= MOVE_PX) why.push(`the rows drifted ${tenth(drift)} px`);
  if (part.owes === "wheel") {
    const sent = sentBy(wheel, part.to) - sentBy(wheel, part.from);
    const strays = moves.filter((move) => {
      const pushed = sentBy(wheel, move.at) - sentBy(wheel, move.at - WHEEL_LAG_MS);
      return pushed === 0 || Math.sign(pushed) !== Math.sign(move.px);
    });
    Object.assign(numbers, {
      sentPx: sent,
      strays: strays.length,
      maxStrayPx: tenth(Math.max(0, ...strays.map((move) => Math.abs(move.px)))),
    });
    if (strays.length > 0)
      why.push(`moved ${String(strays.length)} times against or without the wheel`);
    // Without a common row the sum misses the movement between those shots.
    if (lost === 0 && Math.abs(net - sent) >= 2 * MOVE_PX)
      why.push(`moved ${tenth(net)} px for ${String(sent)} px of wheel`);
  }
  if (part.owes === "arrive") {
    const late = moves.filter((move) => move.at > part.to - ARRIVED_MS);
    if (late.length > 0) why.push("still moved after it arrived");
    if (part.saw?.atEnd === false) why.push("did not end at the end");
    if (part.saw?.sentShows === false) why.push("the sent message does not show whole");
  }
  if (part.owes !== "value" && numbers.blankShots > 0)
    why.push(`${String(numbers.blankShots)} shots show no rows for over ${String(BLANK_PX)} px`);
  // Shots that share no row, or are too far apart, leave part of the movement unseen.
  const unseen = part.owes === "shown" || part.owes === "arrive" ? gaps : gaps + lost;
  const verdict =
    why.length > 0 ? "broken" : unseen > 0 ? "unknown" : part.owes === "value" ? "written" : "kept";
  return { ...read, verdict, why, ...numbers };
}

/** Reads a scene's report: its parts, its layout samples by field, and its wheel. */
export function readReport(report) {
  const fields = report.fields.split(" ");
  return {
    parts: JSON.parse(report.parts),
    samples: JSON.parse(report.samples).map((values) =>
      Object.fromEntries(fields.map((field, at) => [field, values[at] ?? Number.NaN])),
    ),
    wheel: JSON.parse(report.wheel),
  };
}
