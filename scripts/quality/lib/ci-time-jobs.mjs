// When the jobs of landings and of `main` take longer, or wait longer for a runner (ADR-1224). Pure.
import { median, quantile } from "./ci-time-rules.mjs";

/** The newest runs that must agree, and as many more on each side of a change. */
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
/** One more run on either side of the largest change, since one run alone does not place it. */
const CHANGE_MARGIN = 1;
const LEAST_BESIDE_CHANGE = 8;

/** The shards of one job are one family: `Tests (shard 1/6)` is `Tests`. */
const familyOf = (name) => name.replace(/ \(.*\)$/u, "");

/** One run's jobs as `{ id, revision, at, families, waitMs }`: each family's longest job. */
export function jobSample({ id, head_sha: revision, created_at: at }, jobs) {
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
  return { id, revision, at, families, waitMs: median(ended.map(({ waited }) => waited)) };
}

export const addSample = (samples, sample) => [...samples, sample].slice(-KEPT_SAMPLES);

const squares = (values) => {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return values.reduce((sum, value) => sum + (value - mean) ** 2, 0);
};

/** Where `values` changed most: the index of the first one after the change. */
function changeIn(values) {
  let best = { at: LEAST_BESIDE_CHANGE, rest: Infinity };
  for (let at = LEAST_BESIDE_CHANGE; at <= values.length - LEAST_BESIDE_CHANGE; at += 1) {
    const rest = squares(values.slice(0, at)) + squares(values.slice(at));
    if (rest < best.rest) best = { at, rest };
  }
  return best.at;
}

/**
 * The jobs that take a step longer than `levels`, each family's least time since its last step:
 * `{ levels, steps }`, each step `{ family, beforeMs, afterMs, from, to }` with the commits that the
 * largest change lies between. Three of four of the newest runs have to be over the limit.
 */
export function jobSteps(samples, levels = {}) {
  const next = { ...levels };
  const steps = [];
  for (const family of Object.keys(samples.at(-1).families)) {
    const held = samples.filter(({ families }) => families[family] !== undefined);
    if (held.length < NEWEST_SAMPLES) continue;
    const times = held.map(({ families }) => families[family]);
    const newest = times.slice(-NEWEST_SAMPLES);
    const [usual, low, level] = [
      median(newest),
      quantile(newest, JOB_LIMITS.underShare),
      levels[family],
    ];
    if (level === undefined || usual < level) next[family] = usual;
    else if (low >= JOB_LIMITS.step * level && low - level >= JOB_LIMITS.stepMs) {
      const at = changeIn(times);
      next[family] = usual;
      steps.push({
        family,
        beforeMs: level,
        afterMs: usual,
        from: held[Math.max(0, at - 1 - CHANGE_MARGIN)].revision,
        to: held[Math.min(held.length - 1, at + CHANGE_MARGIN)].revision,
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
