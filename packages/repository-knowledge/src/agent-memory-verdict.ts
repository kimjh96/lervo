/**
 * What every agent memory report target shares (ADR-0726, "Agent memory performance"): the samples
 * a verdict needs and the verdicts it can give. Pure.
 */

/** Works, corrected works, delivered texts, deliveries, or timed hooks a target needs to be judged. */
export const AGENT_MEMORY_REPORT_MINIMUM = 30;

/**
 * `too_few`: the window has fewer than the minimum to judge. `no_baseline`: there is nothing to
 * compare it with, such as no work on the same paths before the lessons. `undecided`: the answers not
 * known are enough to turn the result either way.
 */
export type AgentMemoryVerdict = "met" | "missed" | "too_few" | "no_baseline" | "undecided";

export const agentMemoryVerdict = (met: boolean): AgentMemoryVerdict => (met ? "met" : "missed");
