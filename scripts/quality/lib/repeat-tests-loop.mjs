// The repetitions of a request inside its job, one after another until the job's time is over
// (ADR-1142).
import { readRepetition } from "./repeat-tests-result.mjs";

/**
 * Runs `runOnce(number, limitMs)` up to `times` times. A repetition that the limit cut off counts as
 * not run: it neither passed nor failed.
 */
export async function repeat({ times, limitMs, runOnce, now = () => performance.now() }) {
  const ends = now() + limitMs;
  const repetitions = [];
  while (repetitions.length < times) {
    const left = ends - now();
    const ended = left > 0 ? await runOnce(repetitions.length + 1, left) : { late: true };
    if (ended.late) return { repetitions, stopped: "time_limit" };
    repetitions.push(readRepetition(ended));
  }
  return { repetitions, stopped: null };
}
