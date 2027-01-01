// When the times of the whole runs of `main` say that the tests grew (ADR-1224). Pure: each rule
// takes runs, oldest first, and was replayed over a week of real ones and over shuffled orders of
// them, in which nothing can have grown.

/** The newest whole runs that must agree. At four whole runs a day this is a day. */
export const NEWEST_RUNS = 4;
/** The first runs of a new file, which must agree that it is slow. */
export const NEW_FILE_RUNS = 2;
/** The runs before them that say what was usual. */
export const EARLIER_RUNS = 12;
/** As many runs as the rules look at, and the state keeps. */
export const KEPT_RUNS = NEWEST_RUNS + EARLIER_RUNS;
/** With fewer earlier runs than this nothing is usual yet. */
const LEAST_EARLIER = 5;

export const TIME_LIMITS = Object.freeze({
  /** Usual is what this share of the earlier times stays under: a median alone is beaten by noise. */
  usualShare: 0.75,
  /** A file slowed when its best new time is this much over the upper quartile of its earlier ones. */
  slowedRatio: 1.3,
  slowedMs: 4_000,
  /** A test file that comes in at or over this is slow from the start. */
  slowNewMs: 30_000,
  /** The suite grew by another step. */
  suiteStep: 1.1,
  /** All files together take this much longer: a machine, a tool, or a set-up that they share. */
  paceStep: 1.15,
});

/** A file this short says more of the machine's noise than of its speed. */
const TIMED_MS = 1_000;
/** With fewer timed files in common, a run's pace is unknown and taken as usual. */
const LEAST_TIMED_FILES = 50;

export function quantile(values, share) {
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
}

export function median(values) {
  const sorted = values.toSorted((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const timesIn = (runs, file) =>
  runs.flatMap(({ files }) => (files[file] === undefined ? [] : [files[file]]));

/**
 * Adds `measured`, `{ id, revision, at, weights }`, to `runs`, with its pace: how much longer its
 * files took than they usually did. `files` holds the times without it, so that a slow machine, or a
 * run that records functions (ADR-1202), does not make every file look slower.
 */
export function addRun(runs, { id, revision, at, weights }) {
  const earlier = runs.slice(-EARLIER_RUNS);
  const ratios = [...weights].flatMap(([file, time]) => {
    const usual = time > TIMED_MS ? timesIn(earlier, file) : [];
    return usual.length > 0 ? [time / median(usual)] : [];
  });
  const pace = ratios.length >= LEAST_TIMED_FILES ? median(ratios) : 1;
  const files = Object.fromEntries([...weights].map(([file, time]) => [file, time / pace]));
  return [...runs, { id, revision, at, pace, files }].slice(-KEPT_RUNS);
}

const split = (runs) => ({
  earlier: runs.slice(0, -NEWEST_RUNS),
  newest: runs.slice(-NEWEST_RUNS),
});

/**
 * The files that slowed, `[{ file, beforeMs, afterMs }]`, and `held`, those that are still slower,
 * so that each is named once. The best of the newest times has to be over the limit: one slow
 * machine, which can take eight times as long for one file, never is.
 */
export function slowedFiles(runs, held = []) {
  const { earlier, newest } = split(runs);
  const slowed = [];
  const still = [];
  if (earlier.length < LEAST_EARLIER) return { slowed, held };
  for (const file of Object.keys(newest.at(-1).files)) {
    const after = timesIn(newest, file);
    const before = timesIn(earlier, file);
    if (after.length < NEWEST_RUNS || before.length < LEAST_EARLIER) continue;
    const [best, usual] = [Math.min(...after), quantile(before, TIME_LIMITS.usualShare)];
    const over = best >= TIME_LIMITS.slowedRatio * usual && best - usual >= TIME_LIMITS.slowedMs;
    if (over || (held.includes(file) && best > usual)) still.push(file);
    if (over && !held.includes(file))
      slowed.push({ file, beforeMs: median(before), afterMs: median(after) });
  }
  return { slowed, held: still };
}

/** The files that came with the newest runs and are slow in each, `[{ file, afterMs }]`. */
export function slowNewFiles(runs) {
  const earlier = runs.slice(0, -NEW_FILE_RUNS);
  if (earlier.length < LEAST_EARLIER) return [];
  const since = runs.slice(-NEW_FILE_RUNS);
  return Object.keys(since[0].files)
    .filter((file) => timesIn(since, file).length === NEW_FILE_RUNS)
    .filter((file) => timesIn(earlier, file).length === 0)
    .map((file) => ({ file, afterMs: Math.min(...timesIn(since, file)) }))
    .filter(({ afterMs }) => afterMs >= TIME_LIMITS.slowNewMs);
}

/** What each file usually took in the newest runs; one that the last run lacks is gone. */
export function usualTimes(runs) {
  const { newest } = split(runs);
  return Object.fromEntries(
    Object.keys(newest.at(-1).files).map((file) => [
      file,
      Math.round(median(timesIn(newest, file))),
    ]),
  );
}

const total = (files) => Object.values(files).reduce((sum, time) => sum + time, 0);
const lower = (level, now) => (level === null || now.value < level.value ? now : level);

/**
 * Whether the suite grew a step over `level`, the least it was since the last step: `{ level, step }`
 * with `step` as `{ before, after }`, or `null`. Without a level, growth over weeks stays unseen,
 * since each run is then compared only with runs that had grown already.
 */
export function suiteStep(runs, level = null) {
  const { earlier, newest } = split(runs);
  if (earlier.length < LEAST_EARLIER) return { level, step: null };
  const { revision, at } = newest.at(-1);
  const now = { value: median(newest.map(({ files }) => total(files))), revision, at };
  if (level !== null && now.value >= TIME_LIMITS.suiteStep * level.value)
    return { level: now, step: { before: level, after: now } };
  return { level: lower(level, now), step: null };
}

const usualPace = (runs) =>
  quantile(
    runs.map(({ pace }) => pace),
    TIME_LIMITS.usualShare,
  );

/**
 * The same for the pace. One run's pace swings by a fifth, and runs that record functions take turns
 * with runs that do not, so all of the newest runs have to be over what was usual. After a step,
 * `level.since` leaves the runs before it out of what is usual, or each next run would name it again.
 */
export function paceStep(runs, level = null) {
  const { earlier, newest } = split(runs);
  const since = level?.since ?? null;
  const like = since === null ? earlier : earlier.filter(({ at }) => at >= since);
  let before = level;
  if (like.length >= LEAST_EARLIER) {
    const { revision, at } = like.at(-1);
    before = lower(level, { value: usualPace(like), revision, at, since });
  }
  if (before === null) return { level, step: null };
  const { revision, at } = newest.at(-1);
  const best = Math.min(...newest.map(({ pace }) => pace));
  if (best < TIME_LIMITS.paceStep * before.value) return { level: before, step: null };
  return {
    level: { value: usualPace(newest), revision, at, since: newest[0].at },
    step: { before, after: { value: best, revision, at } },
  };
}
