/**
 * ADR-0991: how long work beside the resident's cycles rests between two calls: the check of agents'
 * memory against canon, and the comparison of decision records (ADR-1065). The pace follows the
 * answers: a fixed time between calls leaves the work idle while questions wait, however quickly it
 * is answered.
 */
import { setTimeout as sleep } from "node:timers/promises";

import { ASSESSMENT_TIMEOUT_MILLISECONDS } from "./instruction-capture-assessment.js";

/** A pass starts over after this long, so what was written meanwhile is read and put in its order. */
export const PASS_MILLISECONDS = 5 * 60_000;
/** A call refused because another background call runs asks again this soon. */
const GAP_RETRY_MILLISECONDS = 3_000;
/**
 * The least rest after an answer. Longer than the wait of a refused call, so other work beside the
 * cycles that waits for the host's one gap asks at least once while this one rests.
 */
const LEAST_REST_MILLISECONDS = 4_000;
/** The rest after a call that gave no answer to read, so a broken provider is not asked in a row. */
const UNANSWERED_REST_MILLISECONDS = 30_000;

/** What the last call came to: no gap was free, no answer could be read, or an answer. */
export type BesideCyclesCallEnd = "no_gap" | "unanswered" | "answered";

/**
 * The rest before the next call; after a call that ran, as long as its answer took. The time before
 * the question is left out: the lane made no use of the provider then, so it has rested already. An
 * answer takes no longer than its time limit, so a longer time on the clock is the Mac asleep, and
 * no rest follows from it.
 */
export function restBeforeNextCall(
  end: BesideCyclesCallEnd,
  answeredInMilliseconds: number,
): number {
  if (end === "no_gap") return GAP_RETRY_MILLISECONDS;
  const least = end === "unanswered" ? UNANSWERED_REST_MILLISECONDS : LEAST_REST_MILLISECONDS;
  return Math.max(least, Math.min(answeredInMilliseconds, ASSESSMENT_TIMEOUT_MILLISECONDS));
}

/** Waits, or returns at once when the resident stops. */
export async function waitUnlessStopped(milliseconds: number, signal: AbortSignal): Promise<void> {
  await sleep(milliseconds, undefined, { signal }).catch((error: unknown) => {
    if (!signal.aborted) throw error;
  });
}
