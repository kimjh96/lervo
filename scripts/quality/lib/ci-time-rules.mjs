// When the times of the whole runs of `main` say that the tests grew (ADR-1224). Pure: each rule
// takes runs, oldest first, and was replayed over a week of real ones and over shuffled orders of
// them, in which nothing can have grown.
import { commitsOfRise } from "./ci-time-change.mjs";

/** The newest whole runs that must agree. At four whole runs a day this is a day. */
export const NEWEST_RUNS = 4;
/** The runs in a row that must agree that a new file is slow. */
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
  /** A file slowed when its best new time is this much over the least it usually took. */
  slowedRatio: 1.4,
  slowedMs: 4_000,
  /** A new test file at or over this is slow. */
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

const lower = (level, now) => (level === null || now.value < level.value ? now : level);
const valuesOf = (readings) => readings.map(({ value }) => value);
const usualOf = (readings) => quantile(valuesOf(readings), TIME_LIMITS.usualShare);
/** The readings that a level is compared with: after a step, none from before it. */
const sinceStep = (readings, level) =>
  readings.filter(({ at }) => level === null || level.since === null || at >= level.since);

/**
 * Whether the newest of `readings`, `{ value, revision, at }` oldest first, are a step over the least
 * that was usual since the last step: `{ level, step }`. All of the newest have to be over it, so one
 * slow machine, which can take eight times as long for one file, never is a step. After a step,
 * `level.since` leaves what came before out of what is usual, or each next run would name it again.
 */
function stepOver(readings, level, isOver) {
  const { earlier, newest } = split(readings);
  const like = sinceStep(earlier, level);
  let before = level;
  if (like.length >= LEAST_EARLIER) {
    const { revision, at } = like.at(-1);
    before = lower(level, { value: usualOf(like), revision, at, since: level?.since ?? null });
  }
  const best = Math.min(...valuesOf(newest));
  if (before === null || !isOver(best, before.value)) return { level: before, step: null };
  return { level: levelAfter(newest), step: { before, best, newest } };
}

function levelAfter(newest) {
  const { revision, at } = newest.at(-1);
  return { value: usualOf(newest), revision, at, since: newest[0].at };
}

const readingsOf = (runs, file) =>
  runs.flatMap(({ files, revision, at }) =>
    files[file] === undefined ? [] : [{ value: files[file], revision, at }],
  );
const inEach = (runs, file) => runs.every(({ files }) => files[file] !== undefined);
const isSlower = (best, usual) =>
  best >= TIME_LIMITS.slowedRatio * usual && best - usual >= TIME_LIMITS.slowedMs;

/**
 * The files that slowed, `[{ file, beforeMs, afterMs, from, to }]` with the commits that the change
 * lies between, and the next `levels`: each file's least usual time since it was last named.
 */
export function slowedFiles(runs, levels = {}) {
  const slowed = [];
  const next = {};
  for (const file of new Set(runs.flatMap(({ files }) => Object.keys(files)))) {
    let level = levels[file] ?? null;
    if (inEach(runs.slice(-NEWEST_RUNS), file)) {
      const readings = readingsOf(runs, file);
      const answer = stepOver(readings, level, isSlower);
      if (answer.step !== null) {
        const { before, newest } = answer.step;
        const afterMs = median(valuesOf(newest));
        const commits = commitsOfRise(readings, before, afterMs);
        slowed.push({ file, beforeMs: before.value, afterMs, ...commits });
      }
      level = answer.level;
    }
    if (level !== null) next[file] = level;
  }
  return { slowed, levels: next };
}

/**
 * The new files that are slow in the newest runs, `{ added, levels }` with `added` as
 * `[{ file, afterMs, from, to }]`. A file is new until it has a level: until then it has too few
 * times to be compared with its own. Its level says that it was named.
 */
export function slowNewFiles(runs, levels = {}) {
  const added = [];
  const next = { ...levels };
  const newest = runs.slice(-NEW_FILE_RUNS);
  for (const file of Object.keys(newest.at(-1).files)) {
    const first = runs.findIndex(({ files }) => files[file] !== undefined);
    // In the watch's first runs every file is new.
    if (levels[file] !== undefined || first < LEAST_EARLIER || !inEach(newest, file)) continue;
    const readings = readingsOf(newest, file);
    const afterMs = Math.min(...valuesOf(readings));
    if (afterMs < TIME_LIMITS.slowNewMs) continue;
    added.push({ file, afterMs, from: runs[first - 1].revision, to: newest[0].revision });
    next[file] = levelAfter(readings);
  }
  return { added, levels: next };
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

/**
 * The same for the pace. One run's pace swings by a fifth, and runs that record functions take turns
 * with runs that do not, so all of the newest runs have to be over what was usual.
 */
export function paceStep(runs, level = null) {
  const readings = runs.map(({ pace, revision, at }) => ({ value: pace, revision, at }));
  const isOver = (best, usual) => best >= TIME_LIMITS.paceStep * usual;
  const { level: next, step } = stepOver(readings, level, isOver);
  if (step === null) return { level: next, step: null };
  const { revision, at } = step.newest.at(-1);
  return { level: next, step: { before: step.before, after: { value: step.best, revision, at } } };
}
