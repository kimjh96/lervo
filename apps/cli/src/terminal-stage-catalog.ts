// The stage catalog a terminal observation is written in. Catalog 3 (schema 25) times each
// operation of a terminal `Stop` under its own stage (pli_3c352860); a writer that has not selected
// schema 25 records catalog 2, where those operations shared `lifecycle_inspection`.
import type { ExecutionStageOutcome } from "@lervo/execution-contract";
import {
  terminalStopStageIds,
  type ExecutionStagesObservedEventPayload,
  type TerminalStopStageId,
} from "@lervo/schemas";

type StageObservation = ExecutionStagesObservedEventPayload["stages"][number];

const catalog3Stages: ReadonlySet<string> = new Set(terminalStopStageIds);

/**
 * Catalog 2 summed these under `lifecycle_inspection`. It never measured the session checkpoint or
 * the stop decision, so folding drops them rather than change what catalog 2 meant.
 */
const lifecycleStages: ReadonlySet<string> = new Set<TerminalStopStageId>([
  "stop_reconciliation",
  "turn_expectation",
  "turn_governance",
  "context_outcomes",
]);

const outcomeSeverity: Record<ExecutionStageOutcome, number> = {
  completed: 0,
  abstained: 1,
  cancelled: 2,
  timeout: 3,
  failed: 4,
};

/** The lowest catalog that names every recorded stage. */
export function terminalStageCatalog(stages: readonly StageObservation[]): 2 | 3 {
  return stages.some((stage) => catalog3Stages.has(stage.stageId)) ? 3 : 2;
}

/**
 * Rewrites a catalog 3 observation as catalog 2: the four lifecycle operations become one
 * `lifecycle_inspection` with their summed duration and worst outcome, as catalog 2 recorded them.
 */
export function foldTerminalStopStages(
  payload: ExecutionStagesObservedEventPayload,
): ExecutionStagesObservedEventPayload {
  if (payload.stageCatalogVersion !== 3) return payload;
  const stages: StageObservation[] = [];
  let lifecycle: StageObservation | undefined;
  for (const stage of payload.stages) {
    const folded = stage.stageId === "lifecycle_inspection" || lifecycleStages.has(stage.stageId);
    if (!folded) {
      if (!catalog3Stages.has(stage.stageId)) stages.push(structuredClone(stage));
      continue;
    }
    if (lifecycle === undefined) {
      lifecycle = { ...structuredClone(stage), stageId: "lifecycle_inspection", budgetMs: null };
      stages.push(lifecycle);
      continue;
    }
    lifecycle.durationMs = Math.round((lifecycle.durationMs + stage.durationMs) * 1_000) / 1_000;
    if (outcomeSeverity[stage.outcome] > outcomeSeverity[lifecycle.outcome])
      lifecycle.outcome = stage.outcome;
  }
  return { ...payload, stageCatalogVersion: 2, stages };
}
