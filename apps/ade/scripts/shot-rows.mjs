// Reads one captured shot of a scroll scene (`capture-strips.swift`): where its rows and the dock were
// painted, how far the rows moved from one shot to the next, and how much of the list shows no row.
// `scroll-shots.mjs` judges what that means for a part. Positions are points from the window's top.

/** A run no taller than this inside one row is a pixel its strip mixed, as at a segment's edge. */
const SLIVER_PX = 1;

/**
 * A captured shot with the dock told from the rows by its strip's number: `dock` is where the dock
 * was painted, or null when the shot does not show it, and nothing under it counts as the list.
 * `unpaintedPx` is how much of the window lies below the painted dock, which ends the page: a window
 * that grew before the page was painted at its new size.
 */
export function readShot(shot, dockId) {
  const at = shot.runs.findIndex(([id]) => id === dockId);
  if (at < 0) return { ...shot, dock: null, unpaintedPx: 0 };
  const dock = shot.runs[at][1];
  const end = shot.runs.slice(at).find(([id]) => id !== dockId)?.[1] ?? shot.h;
  return {
    ...shot,
    runs: [...shot.runs.slice(0, at), [-1, dock]],
    dock,
    unpaintedPx: shot.h - end,
  };
}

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
