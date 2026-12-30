import { freshnessCycleNewsworthy, freshnessOutcomeDigest } from "./freshness-cycle-observation.js";
import { appendFreshnessEvent } from "./freshness-events.js";
import type { FreshnessGenerationContext } from "./freshness-generation.js";
import type { FreshnessCycleState } from "./freshness-state-store.js";

type CycleEvent = Parameters<typeof appendFreshnessEvent>[0];

/**
 * Records the cycle's event and returns the digest of the last recorded outcome. A cycle over the
 * same findings that made no progress and reports nothing new records nothing (ADR-0580,
 * generalized by ADR-0598).
 */
export function recordCycleOutcome(input: {
  storage: FreshnessGenerationContext["storage"];
  state: FreshnessCycleState;
  findingsDigest: string;
  payload: CycleEvent["payload"] & {
    cycleId: string;
    admittedCount: number;
    verifiedCount: number;
    appliedCount: number;
    occurredAt: string;
  };
  deferred: string | null;
  candidateCount: number;
  tokensObserved: number;
}): string | null {
  const { state, findingsDigest, payload, deferred, candidateCount, tokensObserved } = input;
  const { cycleId, admittedCount, verifiedCount, appliedCount, occurredAt } = payload;
  const outcomeDigest = freshnessOutcomeDigest(payload);
  const newsworthy = freshnessCycleNewsworthy({
    previous: state,
    findingsDigest,
    outcomeDigest,
    outcome: {
      ...{ deferred, admittedCount, candidateCount, verifiedCount, appliedCount, tokensObserved },
    },
  });
  if (!newsworthy) return state.lastOutcomeDigest ?? null;
  appendFreshnessEvent({
    storage: input.storage,
    type: "document.freshness.cycle.completed",
    correlationId: cycleId,
    coordinate: null,
    occurredAt,
    payload,
  });
  return outcomeDigest;
}
