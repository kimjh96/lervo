import type { KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";

/**
 * Convergence states in which no stage is about to run on the current snapshot: nothing is
 * outstanding, or the obligation is parked until an external change or decision.
 */
const PARKED_STATES: ReadonlySet<KnowledgeConvergenceStatus["state"]> = new Set([
  "idle",
  "current",
  "waiting_authority",
  "attention_required",
]);

/** A stage is mid-flight, or its transaction needs recovery before anything else writes. */
const STAGE_IN_FLIGHT: ReadonlySet<KnowledgeConvergenceStatus["state"]> = new Set([
  "running",
  "recovery_required",
]);

/** Whether freshness takes its own full turn after convergence: convergence has no stage to run. */
export function documentFreshnessMayRun(
  convergence: Pick<KnowledgeConvergenceStatus, "state">,
): boolean {
  return PARKED_STATES.has(convergence.state);
}

/**
 * Whether a document write may land beside convergence in this state. It applies in the knowledge
 * store view without a commit and harvest carries it as a proposal, so queued or waiting work does
 * not keep it back; only a stage in flight does.
 */
export function documentWriteMayLand(
  convergence: Pick<KnowledgeConvergenceStatus, "state">,
): boolean {
  return !STAGE_IN_FLIGHT.has(convergence.state);
}
