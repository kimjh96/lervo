import { writerEventSchemaVersion } from "@lervo/event-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import type { KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";

import type { convergenceRuntimeContext } from "./convergence-runtime-context.js";
import { convergenceStageTurn } from "./convergence-stage-turn.js";
import { withTurnCalls } from "./convergence-turn-calls.js";
import { processConvergenceByWriteRoute } from "./convergence-write-route.js";
import { createConvergenceRuntimeHost } from "./host.js";
import { convergenceStageAdmitted } from "./stage-admission-wait.js";
import { isUpgradePreemption } from "./upgrade-preemption.js";
import type { workerCycleBoundaries } from "./worker-cycle-boundaries.js";
import type { KnowledgeWorkerCycleInput } from "./worker-cycle-contract.js";

type StageContext = Parameters<typeof convergenceStageAdmitted>[0];

/**
 * Runs convergence for one worker turn: its stages see only the calls the turn gives convergence
 * (ADR-0978), so a stage is admitted, and its provider call made, against the same count. A share of
 * the slot that is spent matters only while another repository waits, and then `shouldYield` already
 * ends the turn before a new round, so it is not asked inside one (ADR-1028).
 */
export function runConvergenceTurn(input: {
  cycle: KnowledgeWorkerCycleInput;
  callContext: Omit<StageContext, "providerQuantum">;
  contextFor: (
    storage: ProjectStorage,
    calls: { remaining: number },
  ) => ReturnType<typeof convergenceRuntimeContext>;
  /** The call convergence shares with the rest of the turn. */
  shared: { remaining: number };
  maximumCalls: number;
  maximumStages: number;
  boundaries: ReturnType<typeof workerCycleBoundaries>;
}): Promise<KnowledgeConvergenceStatus> {
  const { storage, workerId, shouldYield } = input.cycle;
  return withTurnCalls(input.shared, input.maximumCalls, (calls) =>
    processConvergenceByWriteRoute({
      storage,
      workerId,
      writableEventSchemaVersion: writerEventSchemaVersion(storage.writableEventSchemaVersion),
      host: (written) => createConvergenceRuntimeHost(input.contextFor(written, calls)),
      maximumStages: input.maximumStages,
      shouldStop: input.boundaries.mustEndRound,
      scanAbandoned: isUpgradePreemption,
      ...convergenceStageTurn({
        now: Date.now,
        admitted: input.boundaries.at((stage) =>
          convergenceStageAdmitted(
            { ...input.callContext, providerQuantum: calls },
            storage.events,
            stage,
          ),
        ),
        contended: shouldYield,
      }),
    }),
  );
}
