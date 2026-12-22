// Judges the painted frames of a scroll scene (`scroll-scenes.mjs`): where each row was in each
// shot, how far the rows moved between shots, and whether that is what the scene's part allows.
// Everything here is pure; positions are points from the window's top.

/** A move smaller than this is the edge of a half-covered pixel. */
const MOVE_PX = 1;
/** A run no taller than this inside one row is a pixel its strip mixed, as at a segment's edge. */
const SLIVER_PX = 1;
/** Rows leave more room than this between them only when some are missing. */
const BLANK_PX = 120;
/** A row that enters is unseen in its first frames, then fades in at the same place within this. */
const ENTRANCE_MS = 50;
/** Two shots further apart than this skipped frames, so nothing is said about the time between. */
const GAP_MS = 60;
/** The last part of an arrival, in which nothing may move. */
const ARRIVED_MS = 1_000;
/** Two things that cross are never both stronger than this; the samples are rounded to a tenth. */
const CROSSING = 0.5;
/** How long after a wheel step its movement may still be under way. */
const WHEEL_LAG_MS = 120;
/**
 * How long before the page hears a wheel step its movement may already be painted: WebKit scrolls
 * on a thread of its own, and a shot was seen 0.4 ms ahead of the page's record. One frame.
 */
const WHEEL_LEAD_MS = 17;

/** The rows a shot shows, each with the first place that tells where the row starts. */
function rowsOf(shot) {
  const rows = [];
  shot.runs.forEach(([id, y, into = 0], at) => {
    const next = shot.runs[at + 1];
    const bottom = next?.[1] ?? shot.h;
    const row = rows.at(-1);
    const sliver = bottom - y <= SLIVER_PX && next?.[0] === row?.id;
    if (row !== undefined && sliver) return;
    if (row?.id !== id) rows.push({ id, top: y, bottom, into, start: null });
    else {
      row.bottom = bottom;
      // A segment starts at a set distance down its row, so it tells where a cut row starts.
      if (into > row.into) row.start ??= y - into;
    }
  });
  return rows.filter((row) => row.id > 0);
}

/**
 * Each row's edges in a shot. The first row can start above the window and the last can end under
 * the dock, so the first one's top is its own only when a segment's edge tells it, and the last
 * one's bottom never is. A list shorter than its view cuts no row, so both are.
 */
export function edges(shot) {
  const named = rowsOf(shot);
  return new Map(
    named.map((run, at) => [
      run.id,
      {
        top: at === 0 && shot.fits !== true ? run.start : run.top,
        bottom: at === named.length - 1 && shot.fits !== true ? null : run.bottom,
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

/** The stretches from `top` to `bottom` whose runs `open` accepts, touching ones as one. */
function stretches(shot, top, bottom, open) {
  const found = [];
  shot.runs.forEach(([id, start], at) => {
    const from = Math.max(start, top);
    const to = Math.min(shot.runs[at + 1]?.[1] ?? shot.h, bottom);
    if (!open(id) || !(to > from)) return;
    if (found.at(-1)?.to === from) found.at(-1).to = to;
    else found.push({ from, to });
  });
  return found;
}

const tallest = (found) => Math.max(0, ...found.map(({ from, to }) => to - from));

/**
 * The tallest stretch of the list, from `top` to `bottom`, that shows no row. A row fading in
 * (id 0) is one, and so is the place where one of the `next` shots shows it fading in: a list that
 * went blank comes back whole, not through a fade.
 */
export function blank(shot, top, bottom, next = []) {
  const empty = stretches(shot, top, bottom, (id) => id < 0);
  return Math.max(
    0,
    ...empty.map(({ from, to }) =>
      Math.min(
        to - from,
        ...next.map((later) => tallest(stretches(later, from, to, (id) => id !== 0))),
      ),
    ),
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

/**
 * Where the list stopped at the top of the pages it had, with the wheel still going: from the last
 * sample before the top to the first after it, with the wheel sent between. A page that lands while
 * the wheel runs is written once the element reaches its top (conversation-scroll.md, limit 1).
 */
function topStops(samples, wheel) {
  const stops = [];
  samples.forEach((sample, at) => {
    if (!(sample.scrollTop <= 0) || samples[at - 1]?.scrollTop <= 0) return;
    const left = samples.findIndex((later, index) => index > at && later.scrollTop > 0);
    if (left < 0) return;
    const from = samples[at - 1]?.at ?? sample.at;
    const to = samples[left].at;
    const px = sentBy(wheel, to) - sentBy(wheel, from);
    if (px > 0) stops.push({ ms: to - from, px });
  });
  return stops;
}

const fits = (sample) => sample.scrollHeight <= sample.logBottom - sample.logTop;
const fades = (sample) => sample.listOpacity < 1 || sample.leaving > 0;

/**
 * The shot with what the page laid out in the frames it can show, since a shot shows a frame a
 * little older than itself. `fits`: the list was shorter than its view. `fades`: the whole list
 * faded, so its strips' colors are mixed with what is behind them and can name another row.
 */
function laidOut(shot, samples) {
  const seen = samples.filter(
    (sample) => sample.at > shot.at - ENTRANCE_MS && sample.at <= shot.at,
  );
  const held = sampleAt(samples, shot.at - ENTRANCE_MS);
  const shown = held === undefined ? seen : [held, ...seen];
  return { ...shot, fits: shown.length > 0 && shown.every(fits), fades: shown.some(fades) };
}

/**
 * How the list came to be shown whole in `laid`: when it was so for good (`wholeAt`), how often it
 * stopped being whole, and how far its last row and the dock moved while it faded in, which the
 * shots cannot tell. The rise of the rows' view or list as it arrives is its entrance, not a wrong place;
 * the dock does not rise with them.
 * A list that leaves for another one stops being whole once, and its frames say nothing of the
 * place of the next one's rows.
 */
function arrival(laid) {
  const whole = laid.map((sample) => sample.rows !== 0 && !fades(sample));
  const left = whole.flatMap((now, at) => (!now && whole[at - 1] === true ? [at] : []));
  const from = whole.lastIndexOf(false) + 1;
  const seen = laid.filter(
    (sample) => sample.view === laid.at(-1)?.view && sample.rows > 0 && sample.listOpacity > 0,
  );
  const spread = (values) => (values.length === 0 ? 0 : Math.max(...values) - Math.min(...values));
  return {
    wholeAt: laid[from]?.at ?? Number.POSITIVE_INFINITY,
    leaves: left.length,
    fadePx: Math.max(
      spread(seen.map((sample) => sample.lastBottom - sample.viewRise - sample.listRise)),
      spread(seen.map((sample) => sample.dockTop)),
    ),
  };
}

/** How strongly the opening words and the rows showed at once; a crossing's halves are 0.5. */
const wordsOverRows = (sample) =>
  sample.rows > 0 ? Math.min(sample.openingOpacity ?? 0, sample.listOpacity ?? 1) : 0;

/** Whether "Jump to latest" showed when the part says it may not, or did not when it should. */
function jumpAmiss(jump, laid, settled) {
  const shows = (sample) => sample?.jumpOpacity > 0;
  if (jump === "never") return shows(settled) || laid.some(shows);
  if (jump === "leaves") return shows(settled);
  return jump === "shows" && !shows(settled);
}

/** Where the list ends: at the dock, or at its last row while the list is shorter than its view. */
function listEnd(sample) {
  return sample !== undefined && fits(sample)
    ? Math.min(sample.lastBottom, sample.dockTop)
    : sample?.dockTop;
}

const tenth = (value) => Math.round(value * 10) / 10;

/**
 * What the shots show of one part. `verdict` is `kept`, `broken`, `written` for a value held
 * against a documented limit (`limits` says which), or `unknown` when the shots cannot tell.
 */
export function judge(part, allShots, samples, wheel) {
  // The last shot before the part shows where its first movement started.
  const stood = allShots.findLast((shot) => shot.at < part.from);
  const within = allShots.filter((shot) => shot.at >= part.from && shot.at <= part.to);
  const shots = (stood === undefined ? within : [stood, ...within]).map((shot) =>
    laidOut(shot, samples),
  );
  const laid = samples.filter((sample) => sample.at >= part.from && sample.at <= part.to);
  const arrived = arrival(laid);
  const opens = part.owes === "opened";
  const seconds = (part.to - part.from) / 1000;
  const read = { scene: part.scene, part: part.part, owes: part.owes, saw: part.saw ?? {} };
  if (within.length < 2) return { ...read, verdict: "unknown", why: ["no shots"] };
  const moves = [];
  let lost = 0;
  let gaps = 0;
  for (let at = 1; at < shots.length; at += 1)
    if (shots[at].at - shots[at - 1].at > GAP_MS) gaps += 1;
  // A shot of a fading list tells no row's place, so the rows are followed across it. What an
  // opened conversation showed before it was whole is another conversation, or a fade.
  const told = shots.filter((shot) => !shot.fades && !(opens && shot.at < arrived.wholeAt));
  for (let at = 1; at < told.length; at += 1) {
    const before = told[at - 1];
    const after = told[at];
    const px = movement(before, after, part.row);
    // A conversation that opens has no rows before its first ones.
    if (px === null && opens && edges(before).size === 0) continue;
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
  const blanks = shots.map((shot, at) => {
    const sample = sampleAt(samples, shot.at);
    // The opening text stands in for the rows; without a list there is nothing to be blank.
    if (sample?.openingOpacity > 0 || shot.fades || Number.isNaN(sample?.logTop)) return 0;
    const next = [];
    for (let later = at + 1; shots[later]?.at - shot.at <= ENTRANCE_MS; later += 1)
      next.push(shots[later]);
    return blank(shot, sample?.logTop ?? 0, listEnd(sample) ?? shot.h, next);
  });
  const settled = sampleAt(samples, part.to);
  const offCenter = laid
    .filter((sample) => sample.jumpOpacity > 0 && !Number.isNaN(sample.jumpOffCenter))
    .map((sample) => Math.abs(sample.jumpOffCenter));
  const numbers = {
    fps: tenth((within.length - 1) / seconds),
    shots: within.length,
    moves: moves.length,
    downs: downs.length,
    maxDownPx: tenth(Math.max(0, ...downs.map((move) => move.px))),
    netPx: tenth(net),
    driftPx: tenth(drift),
    lost,
    gaps,
    blankShots: blanks.filter((px) => px > BLANK_PX).length,
    maxBlankPx: tenth(Math.max(0, ...blanks)),
    // Less than nothing is the room between the last row and the dock.
    coveredPx: tenth((settled?.lastBottom ?? Number.NaN) - (settled?.dockTop ?? Number.NaN)),
    jumpOffCenterPx: tenth(Math.max(0, ...offCenter)),
    openingOverRows: laid.filter((sample) => wordsOverRows(sample) > CROSSING).length,
    fadingShots: shots.filter((shot) => shot.fades).length,
    listLeaves: arrived.leaves,
    fadePx: tenth(arrived.fadePx),
  };
  const why = [];
  const limits = [];
  if (part.owes === "end" && downs.length > 0)
    why.push(`rows came back down ${String(downs.length)} times`);
  if (["still", "shown", "opened"].includes(part.owes) && drift >= MOVE_PX)
    why.push(`the rows drifted ${tenth(drift)} px`);
  if (arrived.leaves > (opens ? 1 : 0)) why.push("the list went away after it showed whole");
  if (opens && arrived.wholeAt > part.to) why.push("the list never showed whole");
  if (opens && arrived.fadePx >= MOVE_PX)
    why.push(`the list or the dock moved ${tenth(arrived.fadePx)} px as it faded in`);
  if (part.owes === "wheel") {
    const sent = sentBy(wheel, part.to) - sentBy(wheel, part.from);
    const strays = moves.filter((move) => {
      const heard = sentBy(wheel, move.at + WHEEL_LEAD_MS);
      const pushed = heard - sentBy(wheel, move.at - WHEEL_LAG_MS);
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
    const stops = topStops(laid, wheel);
    const stopped = stops.reduce((sum, stop) => sum + stop.px, 0);
    const longest = tenth(Math.max(0, ...stops.map((stop) => stop.ms)));
    Object.assign(numbers, { topStops: stops.length, topStopPx: stopped, maxTopStopMs: longest });
    const short = sent - net;
    if (stops.length > 0)
      limits.push(`stopped ${String(stops.length)} times at a landed page, ${longest} ms at most`);
    // Only what the wheel sent during those stops may be missing, and only as a shortfall.
    const explained = short > 0 && short <= stopped + 2 * MOVE_PX;
    if (lost === 0 && Math.abs(short) >= 2 * MOVE_PX && !explained)
      why.push(`moved ${tenth(net)} px for ${String(sent)} px of wheel`);
  }
  if (part.owes === "arrive") {
    const late = moves.filter((move) => move.at > part.to - ARRIVED_MS);
    if (late.length > 0) why.push("still moved after it arrived");
  }
  if (["end", "arrive", "opened"].includes(part.owes)) {
    if (part.saw?.atEnd === false) why.push("did not end at the end");
    if (numbers.coveredPx >= MOVE_PX) why.push(`the last row ends ${numbers.coveredPx} px covered`);
  }
  if (part.saw?.sentShows === false) why.push("the sent message does not show whole");
  if (jumpAmiss(part.jump, laid, settled))
    why.push("Jump to latest shows when it should not, or not");
  if (numbers.jumpOffCenterPx >= MOVE_PX)
    why.push(`Jump to latest stood ${numbers.jumpOffCenterPx} px off center`);
  if (numbers.openingOverRows > 0) why.push("the opening text lay over rows");
  if (part.owes !== "value" && numbers.blankShots > 0)
    why.push(`${String(numbers.blankShots)} shots show no rows for over ${String(BLANK_PX)} px`);
  // Shots that share no row, or are too far apart, leave part of the movement unseen.
  const unseen = part.owes === "shown" || part.owes === "arrive" ? gaps : gaps + lost;
  const held = part.owes === "value" || limits.length > 0 ? "written" : "kept";
  const verdict = why.length > 0 ? "broken" : unseen > 0 ? "unknown" : held;
  return { ...read, verdict, why, limits, ...numbers };
}

/**
 * One verdict for a part captured several times: broken when any run broke, unknown when no run
 * could tell, and written when any run met a limit, so another run never hides it. The runs stay beside it.
 */
export function together(runs) {
  const verdicts = runs.map((run) => run.verdict);
  const verdict =
    ["broken", "written", "kept"].find((name) => verdicts.includes(name)) ?? "unknown";
  return { scene: runs[0].scene, part: runs[0].part, owes: runs[0].owes, verdict, runs };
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
