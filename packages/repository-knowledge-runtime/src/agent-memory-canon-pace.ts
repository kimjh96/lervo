/**
 * ADR-0991: how long the check against canon rests between two calls. The pace follows the answers:
 * a fixed time between calls leaves the check idle while entries wait, however quickly it is
 * answered.
 */
import { ASSESSMENT_TIMEOUT_MILLISECONDS } from "./instruction-capture-assessment.js";

/** A call refused because another background call runs asks again this soon. */
const GAP_RETRY_MILLISECONDS = 3_000;
/**
 * The least rest after an answer. Longer than the wait of a refused call, so the check of another
 * repository that waits for the host's one gap asks at least once while this one rests.
 */
const LEAST_REST_MILLISECONDS = 4_000;
/** The rest after a call that gave no answer to read, so a broken provider is not asked in a row. */
const UNANSWERED_REST_MILLISECONDS = 30_000;

/** What the last call came to: no gap was free, no answer could be read, or an answer. */
export type AgentMemoryCanonCallEnd = "no_gap" | "unanswered" | "answered";

/**
 * The rest before the next call; after a call that ran, as long as its answer took. The time before
 * the question is left out: the lane made no use of the provider then, so it has rested already. An
 * answer takes no longer than its time limit, so a longer time on the clock is the Mac asleep, and
 * no rest follows from it.
 */
export function restBeforeNextCall(
  end: AgentMemoryCanonCallEnd,
  answeredInMilliseconds: number,
): number {
  if (end === "no_gap") return GAP_RETRY_MILLISECONDS;
  const least = end === "unanswered" ? UNANSWERED_REST_MILLISECONDS : LEAST_REST_MILLISECONDS;
  return Math.max(least, Math.min(answeredInMilliseconds, ASSESSMENT_TIMEOUT_MILLISECONDS));
}
