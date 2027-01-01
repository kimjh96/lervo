// When the jobs of landings and of `main` take longer, or wait longer for a runner (ADR-1224). Pure.
import { commitsOfRise } from "./ci-time-change.mjs";
import { median, quantile } from "./ci-time-rules.mjs";

/** The newest runs that must agree. */
const NEWEST_SAMPLES = 20;
/** About two days of landings, which is as far back as a cause is looked for. */
const KEPT_SAMPLES = 120;
/** A day of runs at the least; a burst of pull requests is shorter. */
const WAIT_SAMPLES = 60;
/**
 * The runs in a row that a job may be slow with its machines before that is named. In the real week
 * it was 18 at the most, read from 71 starts, every fifth run.
 */
const SLOW_MACHINE_RUNS = 40;

export const JOB_LIMITS = Object.freeze({
  /** The share of the newest times that may still be under the limit. */
  underShare: 0.25,
  step: 1.15,
  stepMs: 60_000,
  /** The goal of the roadmap for a job's wait. */
  waitMs: 300_000,
});

/**
 * A step this long is work. A job that took a stored result runs its set-up alone, whose steps are
 * all shorter, and says nothing of its time.
 */
const WORK_STEP_MS = 15_000;
/** GitHub gives whole seconds, so a shorter step tells nothing even as a mean. */
const TIMED_STEP_MS = 5_000;
/** Steps whose times follow each other this closely from run to run share what makes them slow. */
const FOLLOWS = 0.6;

/** The shards of one job are one family: `Tests (shard 1/6)` is `Tests`. */
const familyOf = (name) => name.replace(/ \(.*\)$/u, "");

const lasted = ({ started_at: began, completed_at: done }) => Date.parse(done) - Date.parse(began);

/** The time of each step that is long enough to compare, by name. */
const timesOf = (steps) =>
  Object.fromEntries(
    steps
      .filter((step) => step.conclusion === "success" && lasted(step) >= TIMED_STEP_MS)
      .map((step) => [step.name, lasted(step)]),
  );

/**
 * One run's jobs as `{ id, revision, families, waitMs }`: each family's longest job, as `{ ms, steps }`.
 */
export function jobSample({ id, head_sha: revision }, jobs) {
  const worked = jobs
    .filter(({ conclusion }) => conclusion === "success")
    .map((job) => ({
      family: familyOf(job.name),
      waited: Date.parse(job.started_at) - Date.parse(job.created_at),
      ms: lasted(job),
      steps: timesOf(job.steps),
    }))
    .filter(({ steps }) => Object.values(steps).some((ms) => ms >= WORK_STEP_MS));
  if (worked.length === 0) return null;
  const families = {};
  for (const { family, ms, steps } of worked)
    if (ms > (families[family]?.ms ?? 0)) families[family] = { ms, steps };
  return { id, revision, families, waitMs: median(worked.map(({ waited }) => waited)) };
}

/** Runs end in another order than they begin in, and a later sweep can find an earlier run. */
export const addSample = (samples, sample) =>
  [...samples, sample].toSorted((left, right) => left.id - right.id).slice(-KEPT_SAMPLES);

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

/** How closely two series follow each other, from -1 to 1. It is no number when one stands still. */
function correlation(left, right) {
  const [middle, center] = [mean(left), mean(right)];
  const apart = left.map((value, index) => [value - middle, right[index] - center]);
  const sum = (of) => apart.reduce((total, pair) => total + of(pair), 0);
  const spread = Math.sqrt(sum(([one]) => one ** 2) * sum(([, other]) => other ** 2));
  return sum(([one, other]) => one * other) / spread;
}

/** The mean time of each step that most of `readings` ran. A median of whole seconds jumps. */
function usualSteps(readings) {
  const names = new Set(readings.flatMap(({ steps }) => Object.keys(steps)));
  return Object.fromEntries(
    [...names].flatMap((name) => {
      const times = readings.flatMap(({ steps }) => steps[name] ?? []);
      return times.length * 2 > readings.length ? [[name, mean(times)]] : [];
    }),
  );
}

/** Whether two steps of a job follow each other over the `readings` that ran both. */
function follow(readings, one, other) {
  const both = readings.filter(
    ({ steps }) => steps[one] !== undefined && steps[other] !== undefined,
  );
  const times = (name) => both.map(({ steps }) => steps[name]);
  return both.length >= NEWEST_SAMPLES && correlation(times(one), times(other)) >= FOLLOWS;
}

/**
 * How much slower the machines are `now` than `before`, both the usual steps of a job, or `null`
 * where its steps do not tell. One job runs on one machine, which slows all that it computes, while
 * a download follows the network. So the steps that follow the longest one tell it, by their median: a
 * change that makes one of them longer leaves the others. Whether they follow is asked of `earlier`,
 * the readings before the newest: steps that one change made longer seem to follow each other.
 */
function machinePace(before, now, earlier) {
  const [longest, ...others] = Object.keys(now).toSorted((one, two) => now[two] - now[one]);
  const ratios = others
    .filter((name) => before[name] !== undefined && follow(earlier, longest, name))
    .map((name) => now[name] / before[name]);
  return ratios.length === 0 ? null : median(ratios);
}

const isStep = (low, level) =>
  low >= JOB_LIMITS.step * level.value && low - level.value >= JOB_LIMITS.stepMs;

/**
 * The jobs that take a step longer than `levels`, each family's least usual time since its last step:
 * `{ levels, steps, slow, lasting }`, each step `{ family, beforeMs, afterMs, pace, from, to }` with the
 * commits that the change lies between. Three of four of the newest runs have to be over the limit,
 * with the pace of their machines taken out. `slow` holds the jobs that are over it only by that pace,
 * each as `{ ratio, runs }` with its runs in a row, and goes on from the `slow` given. What stays so
 * is no slow hour: then it is in `lasting`, as `{ family, beforeMs, afterMs, ratio }`, once, and is
 * the new level. `level.since` is the first run that the level was measured in: what the job
 * took before says nothing of this step.
 */
export function jobSteps(samples, levels = {}, slow = {}) {
  const next = { ...levels };
  const nextSlow = { ...slow };
  const [steps, lasting] = [[], []];
  for (const family of Object.keys(samples.at(-1).families)) {
    const readings = samples.flatMap(({ id, revision, families }) =>
      families[family] === undefined
        ? []
        : [{ id, revision, value: families[family].ms, steps: families[family].steps }],
    );
    if (readings.length < NEWEST_SAMPLES) continue;
    const newest = readings.slice(-NEWEST_SAMPLES);
    const times = newest.map(({ value }) => value);
    const level = levels[family];
    delete nextSlow[family];
    const now = {
      value: median(times),
      steps: usualSteps(newest),
      revision: newest.at(-1).revision,
      since: newest[0].id,
    };
    if (level === undefined || now.value < level.value) {
      next[family] = now;
      continue;
    }
    const low = quantile(times, JOB_LIMITS.underShare);
    if (!isStep(low, level)) continue;
    const pace = machinePace(level.steps, now.steps, readings.slice(0, -NEWEST_SAMPLES));
    // The pace is a mean too: while slow machines come in, both hold the same share of them.
    if (pace !== null && !isStep(mean(times) / pace, level)) {
      const runs = (slow[family]?.runs ?? 0) + 1;
      if (runs < SLOW_MACHINE_RUNS) nextSlow[family] = { ratio: pace, runs };
      else {
        next[family] = now;
        lasting.push({ family, beforeMs: level.value, afterMs: now.value, ratio: pace });
      }
      continue;
    }
    const since = readings.filter(({ id }) => id >= level.since);
    next[family] = now;
    steps.push({
      family,
      beforeMs: level.value,
      afterMs: now.value,
      pace,
      ...commitsOfRise(since, level, now.value),
    });
  }
  return { levels: next, steps, slow: nextSlow, lasting };
}

/** Whether jobs wait over the goal: `{ waiting, waitMs, began }`, where `began` tells it is new. */
export function runnerWait(samples, waiting = false) {
  const waits = samples.slice(-WAIT_SAMPLES).map(({ waitMs }) => waitMs);
  if (waits.length < WAIT_SAMPLES) return { waiting, waitMs: null, began: false };
  const waitMs = median(waits);
  const over = waitMs >= JOB_LIMITS.waitMs;
  return { waiting: over, waitMs, began: over && !waiting };
}
