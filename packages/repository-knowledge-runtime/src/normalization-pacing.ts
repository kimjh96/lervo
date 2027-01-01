// ADR-1161: what an obligation does with the documents a full backlog holds. It passes them by, runs
// every stage behind normalization, and waits; it takes them up again once the backlog has room.
import type {
  KnowledgeConvergenceInput,
  KnowledgeConvergenceStageResult,
} from "@lervo/repository-knowledge";

import { assessmentRemains, NORMALIZATION_TURN_SKIP } from "./assessment-normalization-turns.js";
import type { ParkedConvergenceSource } from "./convergence-parking.js";
import { parkedLifecycleCurrencyReasons } from "./lifecycle-plan-parking.js";
import { normalizationBacklogFull, readNormalizationBacklog } from "./normalization-backlog.js";
import { convergenceSourceObservation } from "./source-observation.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import { completeConvergenceStage, waitingConvergenceStage } from "./stage-receipt.js";

/** Why documents wait although nothing is wrong with them. */
export const NORMALIZATION_BACKLOG_FULL = "knowledge_normalization_backlog_full";

/** Whether the wait still holds. A backlog that cannot be read holds it; the status says unread. */
export async function normalizationBacklogHolds(repositoryRoot: string): Promise<boolean> {
  try {
    return normalizationBacklogFull(await readNormalizationBacklog(repositoryRoot));
  } catch {
    return true;
  }
}

/** Whether generation left documents for later in this obligation because the backlog was full. */
function normalizationPaced(state: KnowledgeConvergenceInput): boolean {
  return state.stageData.normalizationPaced === true;
}

/**
 * Keeps generation from making a batch while the backlog is full; `null` lets it go on. While
 * assessments remain the turn is skipped. After the last one the documents are passed by, so the
 * stages behind normalization still run, and lifecycle verification then waits for the backlog.
 */
export async function paceNormalization(input: {
  context: ConvergenceRuntimeContext;
  state: KnowledgeConvergenceInput;
  waitingDocuments: number;
  parkedSources: ParkedConvergenceSource[];
  skipTurn: (
    reason: string,
    proof: Record<string, unknown>,
  ) => Promise<KnowledgeConvergenceStageResult>;
}): Promise<KnowledgeConvergenceStageResult | null> {
  const { context, state, waitingDocuments, parkedSources } = input;
  const backlog = await readNormalizationBacklog(context.storage.paths.repositoryRoot);
  if (!normalizationBacklogFull(backlog)) return null;
  if (assessmentRemains(state))
    return input.skipTurn(NORMALIZATION_TURN_SKIP.backlogFull, { backlog, waitingDocuments });
  return completeConvergenceStage({
    sources: convergenceSourceObservation(context),
    artifacts: context.storage.artifacts,
    state,
    stage: "normalization_generation",
    nextStage: "normalization_review",
    stageData: { normalizationBatch: null, parkedSources, normalizationPaced: true },
    proof: { status: "documents_paced", backlog, waitingDocuments },
  });
}

/**
 * The pending documents this obligation passed by, and whether they and the parked sources are all
 * that keeps the repository from being current.
 */
export function pacedDocuments(input: {
  state: KnowledgeConvergenceInput;
  parked: readonly ParkedConvergenceSource[];
  pendingNormalization: readonly string[];
  currencyReasons: readonly string[];
}): { paced: string[]; nothingElseLeft: boolean } {
  const { state, parked, pendingNormalization, currencyReasons } = input;
  const parkedNormalization = new Set(
    parked.filter((item) => item.stage === "normalization").map((item) => item.path),
  );
  const left = pendingNormalization.filter((path) => !parkedNormalization.has(path));
  const paced = normalizationPaced(state) ? left : [];
  const parkedLifecycle = parkedLifecycleCurrencyReasons(parked);
  return {
    paced,
    nothingElseLeft:
      parked.length + paced.length > 0 &&
      left.length === paced.length &&
      currencyReasons.every(
        (reason) =>
          (reason === "normalization_pending" && pendingNormalization.length > 0) ||
          parkedLifecycle.has(reason),
      ),
  };
}

/** Gives the documents passed by their turn once agents were shown enough of what waits. */
export async function resumePacedNormalization(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
): Promise<KnowledgeConvergenceStageResult | null> {
  if (!normalizationPaced(state)) return null;
  const backlog = await readNormalizationBacklog(context.storage.paths.repositoryRoot);
  if (normalizationBacklogFull(backlog)) return null;
  return completeConvergenceStage({
    sources: convergenceSourceObservation(context),
    artifacts: context.storage.artifacts,
    state,
    stage: "lifecycle_verification",
    nextStage: "normalization_generation",
    stageData: { normalizationPaced: false },
    proof: { status: "normalization_resumed", backlog },
  });
}

/** Ends the obligation's work for now: `documents` wait for the backlog, and nothing else is left. */
export async function waitForNormalizationBacklog(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  documents: number,
): Promise<KnowledgeConvergenceStageResult> {
  return waitingConvergenceStage({
    artifacts: context.storage.artifacts,
    state,
    reason: NORMALIZATION_BACKLOG_FULL,
    dependency: {
      schemaVersion: 1,
      kind: "normalization_backlog",
      code: NORMALIZATION_BACKLOG_FULL,
      snapshotHash: state.snapshotHash,
      delegationHash: state.baseline.delegationHash,
      waitingDocuments: documents,
      ...(await readNormalizationBacklog(context.storage.paths.repositoryRoot)),
    },
  });
}
