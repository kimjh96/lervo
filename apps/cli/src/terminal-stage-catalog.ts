// The stage catalog a terminal observation is written in. Catalog 3 (schema 25) times each
// operation of a terminal `Stop` under its own stage (pli_3c352860), and catalog 4 (schema 27) each
// operation of its reconciliation as a child of `stop_reconciliation` (pli_4d81b213). A writer that
// has not selected a catalog's schema records the next older one.
import type { ExecutionStageOutcome } from "@lervo/execution-contract";
import {
  stopReconciliationStageIds,
  terminalStopStageIds,
  type ExecutionStagesObservedEventPayload,
  type TerminalStopStageId,
} from "@lervo/schemas";

type StageObservation = ExecutionStagesObservedEventPayload["stages"][number];

const catalog3Stages: ReadonlySet<string> = new Set(terminalStopStageIds);
const catalog4Stages: ReadonlySet<string> = new Set(stopReconciliationStageIds);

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
export function terminalStageCatalog(stages: readonly StageObservation[]): 2 | 3 | 4 {
  if (stages.some((stage) => catalog4Stages.has(stage.stageId))) return 4;
  return stages.some((stage) => catalog3Stages.has(stage.stageId)) ? 3 : 2;
}

/**
 * Rewrites a catalog 4 observation as catalog 3: the reconciliation's operations go, since
 * `stop_reconciliation` already holds their time, as catalog 3 recorded it.
 */
export function foldReconciliationStages(
  payload: ExecutionStagesObservedEventPayload,
): ExecutionStagesObservedEventPayload {
  if (payload.stageCatalogVersion !== 4) return payload;
  return {
    ...payload,
    stageCatalogVersion: 3,
    stages: payload.stages
      .filter((stage) => !catalog4Stages.has(stage.stageId))
      .map((stage) => structuredClone(stage)),
  };
}

/**
 * Rewrites a catalog 3 or 4 observation as catalog 2: the four lifecycle operations become one
 * `lifecycle_inspection` with their summed duration and worst outcome, as catalog 2 recorded them.
 */
export function foldTerminalStopStages(
  observed: ExecutionStagesObservedEventPayload,
): ExecutionStagesObservedEventPayload {
  const payload = foldReconciliationStages(observed);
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
