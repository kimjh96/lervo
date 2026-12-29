import {
  processRepositoryKnowledgeJobs,
  withProcessCostScope,
  type RepositoryKnowledgeJobOutcome,
} from "@lervo/repository-knowledge";

import { changeReviewDeferred } from "./change-review-admission.js";
import { createChangeReviewHost } from "./change-review-host.js";
import type { OwnerTurnCaptureWorkResult } from "./owner-turn-capture-work.js";
import { runPracticeLearningCycle } from "./practice-stage.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import type { KeptFindings, KnowledgeWorkerCycleInput } from "./worker-cycle-contract.js";

export interface CycleIntake {
  ownerTurns: OwnerTurnCaptureWorkResult;
  outcomes: RepositoryKnowledgeJobOutcome[];
}

/**
 * The steps that take in what arrived since the last cycle: owner turns, practice, and change
 * review. They come before convergence, except in the turn after one that never reached it
 * (ADR-1053). `null`: the cycle gives way, and what is left stays queued.
 */
export async function runCycleIntake(input: {
  cycle: Pick<KnowledgeWorkerCycleInput, "storage" | "workerId" | "applyOwnerStatedInstructions">;
  ownerTurnWork: (
    apply: KnowledgeWorkerCycleInput["applyOwnerStatedInstructions"],
  ) => Promise<OwnerTurnCaptureWorkResult>;
  practiceContext: Parameters<typeof runPracticeLearningCycle>[0];
  reviewContext: ConvergenceRuntimeContext;
  mustYield: () => Promise<boolean>;
  kept: Pick<KeptFindings, "outcomes">;
}): Promise<CycleIntake | null> {
  const { cycle, mustYield, kept } = input;
  // Owner-turn capture (ADR-0467) runs first: it is small, bounded per cycle, and its result is
  // what the next prompt shows. Its failure leaves the queue for a later cycle and blocks nothing.
  if (await mustYield()) return null;
  // ADR-0545: the owner stated the rules it applies between capture and scope derivation, so no
  // review command waits on the owner or an agent, and a captured rule is due for derivation in the
  // cycle that stores it (ADR-0732). A failure leaves every candidate for the next cycle.
  const ownerTurns = await input.ownerTurnWork(cycle.applyOwnerStatedInstructions);
  if (await mustYield()) return null;
  await withProcessCostScope("practice", () =>
    runPracticeLearningCycle(input.practiceContext, "write"),
  );
  if (await mustYield()) return null;
  // Live work or a paused provider leaves change jobs queued instead of spending their attempts.
  const outcomes = await withProcessCostScope("change_review", async () =>
    (await changeReviewDeferred(input.reviewContext))
      ? []
      : processRepositoryKnowledgeJobs({
          repositoryRoot: cycle.storage.paths.repositoryRoot,
          events: cycle.storage.events,
          artifacts: cycle.storage.artifacts,
          workerId: cycle.workerId,
          maximumJobs: 1,
          host: createChangeReviewHost(input.reviewContext),
        }),
  );
  kept.outcomes = outcomes;
  return { ownerTurns, outcomes };
}
