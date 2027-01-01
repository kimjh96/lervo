// When the jobs of landings and of `main` take longer, or wait longer for a runner (ADR-1224). Pure.
import { commitsOfRise } from "./ci-time-change.mjs";
import { median, quantile } from "./ci-time-rules.mjs";

/** The newest runs that must agree. */
const NEWEST_SAMPLES = 20;
/** About two days of landings, which is as far back as a cause is looked for. */
const KEPT_SAMPLES = 120;
/** A day of runs at the least; a burst of pull requests is shorter. */
const WAIT_SAMPLES = 60;

export const JOB_LIMITS = Object.freeze({
  /** The share of the newest times that may still be under the limit. */
  underShare: 0.25,
  step: 1.15,
  stepMs: 60_000,
  /** The goal of the roadmap for a job's wait. */
  waitMs: 300_000,
});

/** A job that took a stored result ends at once, and says nothing of its time. */
const WORKED_MS = 30_000;

/** The shards of one job are one family: `Tests (shard 1/6)` is `Tests`. */
const familyOf = (name) => name.replace(/ \(.*\)$/u, "");

/** One run's jobs as `{ id, revision, families, waitMs }`: each family's longest job. */
export function jobSample({ id, head_sha: revision }, jobs) {
  const ended = jobs
    .filter(({ conclusion }) => conclusion === "success")
    .map(({ name, created_at: asked, started_at: began, completed_at: done }) => ({
      family: familyOf(name),
      waited: Date.parse(began) - Date.parse(asked),
      took: Date.parse(done) - Date.parse(began),
    }))
    .filter(({ took }) => took >= WORKED_MS);
  if (ended.length === 0) return null;
  const families = {};
  for (const { family, took } of ended) families[family] = Math.max(families[family] ?? 0, took);
  return { id, revision, families, waitMs: median(ended.map(({ waited }) => waited)) };
}

/** Runs end in another order than they begin in, and a later sweep can find an earlier run. */
export const addSample = (samples, sample) =>
  [...samples, sample].toSorted((left, right) => left.id - right.id).slice(-KEPT_SAMPLES);

/**
 * The jobs that take a step longer than `levels`, each family's least usual time since its last step:
 * `{ levels, steps }`, each step `{ family, beforeMs, afterMs, from, to }` with the commits that the
 * change lies between. Three of four of the newest runs have to be over the limit. `level.since` is
 * the first run that the level was measured in: what the job took before says nothing of this step.
 */
export function jobSteps(samples, levels = {}) {
  const next = { ...levels };
  const steps = [];
  for (const family of Object.keys(samples.at(-1).families)) {
    const readings = samples.flatMap(({ id, revision, families }) =>
      families[family] === undefined ? [] : [{ id, revision, value: families[family] }],
    );
    if (readings.length < NEWEST_SAMPLES) continue;
    const newest = readings.slice(-NEWEST_SAMPLES);
    const times = newest.map(({ value }) => value);
    const [usual, low, level] = [
      median(times),
      quantile(times, JOB_LIMITS.underShare),
      levels[family],
    ];
    const now = { value: usual, revision: newest.at(-1).revision, since: newest[0].id };
    if (level === undefined || usual < level.value) next[family] = now;
    else if (low >= JOB_LIMITS.step * level.value && low - level.value >= JOB_LIMITS.stepMs) {
      const since = readings.filter(({ id }) => id >= level.since);
      next[family] = now;
      steps.push({
        family,
        beforeMs: level.value,
        afterMs: usual,
        ...commitsOfRise(since, level, usual),
      });
    }
  }
  return { levels: next, steps };
}

/** Whether jobs wait over the goal: `{ waiting, waitMs, began }`, where `began` tells it is new. */
export function runnerWait(samples, waiting = false) {
  const waits = samples.slice(-WAIT_SAMPLES).map(({ waitMs }) => waitMs);
  if (waits.length < WAIT_SAMPLES) return { waiting, waitMs: null, began: false };
  const waitMs = median(waits);
  const over = waitMs >= JOB_LIMITS.waitMs;
  return { waiting: over, waitMs, began: over && !waiting };
}
