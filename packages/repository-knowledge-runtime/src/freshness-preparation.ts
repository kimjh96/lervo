import { withProcessCostScope } from "@lervo/repository-knowledge";

import { withTurnCalls } from "./convergence-turn-calls.js";
import type { DocumentFreshnessCycleResult } from "./freshness-stage.js";
import { runReservedFreshnessCycle } from "./freshness-write-route.js";
import { readMaintenanceObservation } from "./maintenance-observation.js";
import { reserveFreshnessPreparation } from "./maintenance-schedule.js";

/**
 * ADR-1025: the provider calls the reserved preparation may make in one resident turn. A finding
 * of four pages takes four calls to ask and, when nothing needs to change, four to review. The
 * bound belongs to the host, because every other repository waits while a turn holds the slot.
 */
export const FRESHNESS_PREPARATION_CALLS_PER_TURN = 8;

/** ADR-1025: the findings one reserved cycle admits, so that the calls settle one instead of starting many. */
const FINDINGS_PER_RESERVED_CYCLE = 1;

type ReservedCycleContext = Parameters<typeof runReservedFreshnessCycle>[0]["context"];
type CompletedCycle = Extract<DocumentFreshnessCycleResult, { status: "completed" }>;

/**
 * Every third cycle's freshness step before the other stages. It applies in the store view what it
 * verified, unless a convergence stage is in flight.
 * `null`: this cycle's turn does not prepare.
 */
export async function prepareDocumentFreshness(
  /** Its quantum is the call the rest of the turn shares; what preparation spends is taken from it. */
  context: ReservedCycleContext & { providerQuantum: { remaining: number } },
  maximumCalls: number,
  mustYield: () => Promise<boolean>,
): Promise<DocumentFreshnessCycleResult | null> {
  const root = context.storage.paths.repositoryRoot;
  if (!(await reserveFreshnessPreparation(root))) return null;
  const observed = await readMaintenanceObservation(root, context.storage.manifest.projectId);
  return withTurnCalls(context.providerQuantum, maximumCalls, (calls) => {
    const cycle = () =>
      withProcessCostScope("freshness_prepare", () =>
        runReservedFreshnessCycle({
          context: { ...context, providerQuantum: calls },
          maximumCandidates: FINDINGS_PER_RESERVED_CYCLE,
          convergence: observed?.status ?? null,
        }),
      );
    return settleInOneTurn(cycle, async () => calls.remaining > 0 && !(await mustYield()));
  });
}

/**
 * ADR-1025: a cycle that proposed "no change needed" leaves its review to the next cycle. That
 * cycle runs in this turn when it may, before a commit moves the sources the answers stand on. It
 * reviews the waiting proposal before anything else and observes nothing.
 */
async function settleInOneTurn(
  cycle: () => Promise<DocumentFreshnessCycleResult>,
  mayGoOn: () => Promise<boolean>,
): Promise<DocumentFreshnessCycleResult> {
  const asked = await cycle();
  if (asked.status !== "completed" || asked.candidateCount === 0 || !asked.reviewDue) return asked;
  if (!(await mayGoOn())) return asked;
  const reviewed = await cycle();
  return reviewed.status === "completed" ? joined(asked, reviewed) : asked;
}

/** One result for both cycles: what each did is added up, and where the second ended stands. */
const joined = (asked: CompletedCycle, reviewed: CompletedCycle): CompletedCycle => ({
  ...asked,
  verifiedCount: asked.verifiedCount + reviewed.verifiedCount,
  appliedCount: asked.appliedCount + reviewed.appliedCount,
  deferred: reviewed.deferred ?? asked.deferred,
  reviewDue: reviewed.reviewDue,
});
