import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";

import { runAgentMemoryStep, type AgentMemoryStep } from "./agent-memory-step-failures.js";
import { ResidentStepError } from "./failure.js";
import { foregroundWorkPending } from "./foreground-admission.js";
import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import { agentMemoryWritable } from "./knowledge-store-writability.js";
import type { AutonomousKnowledgeWorkerInput } from "./loop-options.js";
import { residentFailureCause } from "./resident-failure-cause.js";

/**
 * One pass of a judgment of agents' memory that runs beside full cycles (ADR-0973, ADR-1071): it
 * opens the project's store, and keeps the step's failure where the owner and agents see it. Null
 * when the store takes no write from this host, or when a stop cut the pass short.
 */
export async function runResidentMemoryPass<Result>(
  worker: AutonomousKnowledgeWorkerInput,
  signal: AbortSignal,
  step: Extract<AgentMemoryStep, "canon" | "ground">,
  judge: (context: InstructionCaptureContext, store: KnowledgeStoreStorage) => Promise<Result>,
): Promise<Result | null> {
  const root = worker.storage.paths.repositoryRoot;
  const pass = async () => {
    const store = await openKnowledgeStoreStorage(root);
    try {
      if (!agentMemoryWritable(store)) return null;
      return await judge(
        {
          storage: worker.storage,
          provider: worker.provider,
          ...(worker.executable === undefined ? {} : { executable: worker.executable }),
          ...(worker.admissionDirectory === undefined
            ? {}
            : { admissionDirectory: worker.admissionDirectory }),
          signal,
          liveWorkPending: foregroundWorkPending(root),
          now: () => new Date(),
        },
        store,
      );
    } finally {
      await store.close();
    }
  };
  let failure: { error: unknown } | null = null;
  const result = await runAgentMemoryStep({
    root,
    step,
    now: new Date(),
    run: () =>
      pass().catch((error: unknown) => {
        // What a stop cut short is no failure of the step.
        if (signal.aborted) return null;
        failure = { error };
        throw error;
      }),
    unkept: (kept, _why, error) =>
      worker.onFailure(
        new ResidentStepError(
          "agent_memory_step_unkept",
          `Lervo could not keep the outcome of the memory step ${kept}: ${residentFailureCause(error) ?? "unknown"}.`,
        ),
        `memory_${step}`,
      ),
  });
  if (failure !== null) throw (failure as { error: unknown }).error;
  return result ?? null;
}
