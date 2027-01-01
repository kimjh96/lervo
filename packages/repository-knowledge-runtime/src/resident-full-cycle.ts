import { withProcessCostScope } from "@lervo/repository-knowledge";

import type { ConvergenceOwnerVerdict } from "./convergence-owner-verdict.js";
import { heldOffByOwnTurn, turnEndsInTime } from "./cycle-turn-wait.js";
import { CONVERGENCE_CALLS_PER_TURN } from "./convergence-turn-calls.js";
import { FRESHNESS_PREPARATION_CALLS_PER_TURN } from "./freshness-preparation.js";
import { acquireFullCycleAdmission } from "./full-cycle-admission.js";
import { boundFullCycleHold } from "./full-cycle-hold-bound.js";
import { recordingFullCycleSteps } from "./full-cycle-step.js";
import type { AutonomousKnowledgeWorkerInput } from "./loop-options.js";
import type { ResidentActivity } from "./resident-activity.js";
import type { residentHealthWriter } from "./resident-health-writer.js";
import type { ResidentStep } from "./resident-progress.js";
import { runAutonomousKnowledgeWorker } from "./worker.js";

/**
 * A resident's full cycle under the host's one full-cycle admission. It reports the resident as
 * busy while it waits and running once admitted, and tells `step` which of the two it does. The
 * wait and the release are cost scopes of their own, so a cycle's report parts waiting from work.
 */
export function residentFullCycle(
  input: AutonomousKnowledgeWorkerInput,
  resident: {
    signal: AbortSignal;
    activity: ResidentActivity;
    health: Pick<ReturnType<typeof residentHealthWriter>, "report" | "state">;
    verdict: () => ConvergenceOwnerVerdict | null;
  },
) {
  const { activity, health } = resident;
  let owned: AbortController | null = null;
  return {
    /** Aborts the cycle in flight: an observation proved this host no longer owns convergence. */
    abandon: () => owned?.abort(),
    /**
     * `alone` keeps the resident's other holders of the worker lock out of the cycle's work, and
     * answers null when `ends` says that the one in flight did not end in time.
     */
    run: async (
      step: ResidentStep,
      alone: <T>(
        work: () => Promise<T>,
        ends: (turn: Promise<void>) => Promise<boolean>,
      ) => Promise<T | null>,
    ) => {
      step.moved();
      health.report("running", null);
      const observed = resident.verdict();
      owned = new AbortController();
      const signal = AbortSignal.any([resident.signal, owned.signal]);
      const admission = await withProcessCostScope("admission_wait", () =>
        activity.admission(() =>
          acquireFullCycleAdmission({
            repositoryRoot: input.storage.paths.repositoryRoot,
            signal,
            ...(input.admissionDirectory === undefined
              ? {}
              : { directory: input.admissionDirectory }),
            onWait: () => {
              step.waiting();
              health.report("busy", "knowledge_cycle_admission_wait");
            },
          }),
        ),
      );
      const hold = boundFullCycleHold(admission, Date.now);
      try {
        step.moved();
        if (health.state() !== "running") health.report("running", null);
        return await recordingFullCycleSteps(
          admission,
          async () => {
            const work = () =>
              runAutonomousKnowledgeWorker({
                ...input,
                maximumProviderCallsPerTurn: 1,
                maximumConvergenceCallsPerTurn: CONVERGENCE_CALLS_PER_TURN,
                maximumFreshnessPreparationCallsPerTurn: FRESHNESS_PREPARATION_CALLS_PER_TURN,
                shouldYield: () => admission.contended(),
                yieldToUpgrade: hold.mustAbandon,
                abandonCall: hold.mustAbandonCall,
                mustYield: hold.mustYield,
                beginAsking: hold.beginAsking,
                yieldReason: hold.yieldReason,
                onBoundary: step.moved,
                signal,
                ...(observed === null ? {} : { owner: async () => observed }),
              });
            const ends = (turn: Promise<void>) => turnEndsInTime(turn, hold, signal);
            return (await alone(work, ends)) ?? (await heldOffByOwnTurn(hold));
          },
          { now: Date.now },
        );
      } finally {
        owned = null;
        hold.end();
        await withProcessCostScope("admission_release", () => admission.release());
      }
    },
  };
}
