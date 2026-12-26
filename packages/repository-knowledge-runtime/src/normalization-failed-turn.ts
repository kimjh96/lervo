// ADR-0958: how a failed normalization turn leaves the assessments still to come.
import {
  normalizedConvergenceFailure,
  settledConvergenceFailureState,
  type KnowledgeConvergenceInput,
  type KnowledgeConvergenceStageResult,
} from "@lervo/repository-knowledge";

import { assessmentRemains } from "./assessment-normalization-turns.js";
import type { ParkedConvergenceSource } from "./convergence-parking.js";
import { settledStaleNormalization } from "./normalization-stale.js";
import type { captureConvergenceSources } from "./source-capture.js";
import { convergenceSourceObservation } from "./source-observation.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import { completeConvergenceStage } from "./stage-receipt.js";

/** Failed turns one document may take at the same bytes before it waits for the last assessment. */
export const MAXIMUM_FAILED_NORMALIZATION_TURNS = 3;

/** One document whose turns failed: the bytes it had, how many turns, and the last failure. */
interface FailedTurnDocument {
  contentHash: string;
  attempts: number;
  failureCode: string;
}

/** The documents of the batch the obligation carries; none when it carries no readable batch. */
export function normalizationBatchPaths(state: KnowledgeConvergenceInput): readonly string[] {
  const batch = state.stageData.normalizationBatch as { paths?: unknown } | null | undefined;
  return Array.isArray(batch?.paths) ? (batch.paths as string[]) : [];
}

/** The content hash of every source as the obligation last captured it. */
export function currentSourceHashes(state: KnowledgeConvergenceInput): Map<string, string> {
  const capture = state.stageData.sourceCapture as
    ReturnType<typeof captureConvergenceSources> | undefined;
  return new Map(
    (capture?.sources ?? state.baseline.sources).map((source) => [source.path, source.contentHash]),
  );
}

/** The documents whose turns failed, as long as they still have the bytes that failed. */
export function documentsOfFailedTurns(
  state: KnowledgeConvergenceInput,
): Map<string, FailedTurnDocument> {
  const recorded = state.stageData.normalizationFailedTurns as
    Record<string, FailedTurnDocument> | undefined;
  if (recorded === undefined) return new Map();
  const hashes = currentSourceHashes(state);
  return new Map(
    Object.entries(recorded).filter(([path, { contentHash }]) => hashes.get(path) === contentHash),
  );
}

/**
 * The assessed documents a turn may take. While assessments remain, a document whose turn failed
 * comes after every other one, and after `MAXIMUM_FAILED_NORMALIZATION_TURNS` it waits for the last
 * assessment, so a bad document costs a few turns, not one per workset.
 */
export function documentsReadyForTurn(
  state: KnowledgeConvergenceInput,
  assessed: readonly string[],
): ReadonlySet<string> {
  if (!assessmentRemains(state)) return new Set(assessed);
  const failed = documentsOfFailedTurns(state);
  const untried = assessed.filter((path) => !failed.has(path));
  if (untried.length) return new Set(untried);
  return new Set(
    assessed.filter((path) => failed.get(path)!.attempts < MAXIMUM_FAILED_NORMALIZATION_TURNS),
  );
}

/**
 * Runs one normalization stage. While assessments remain, a failure ends only the turn and counts
 * against `paths`; a failure before any document was chosen has none. The proof keeps the cause.
 * A failure that waits for someone, needs a recovery, or found other source bytes keeps its own
 * handling, and so does every failure once no assessment is left.
 */
export async function normalizationTurn(input: {
  context: ConvergenceRuntimeContext;
  state: KnowledgeConvergenceInput;
  stage: "normalization_generation" | "normalization_review";
  paths: readonly string[];
  parkedSources?: ParkedConvergenceSource[];
  assertLease: () => void;
  run: () => Promise<KnowledgeConvergenceStageResult>;
}): Promise<KnowledgeConvergenceStageResult> {
  try {
    return await input.run();
  } catch (error) {
    return endFailedTurn(input, error);
  }
}

async function endFailedTurn(
  input: Omit<Parameters<typeof normalizationTurn>[0], "run">,
  error: unknown,
): Promise<KnowledgeConvergenceStageResult> {
  const { context, state } = input;
  const failureCode = normalizedConvergenceFailure(error);
  if (
    !assessmentRemains(state) ||
    context.signal.aborted ||
    failureCode === "knowledge_cancelled" ||
    settledConvergenceFailureState(failureCode) !== "attention_required"
  )
    throw error;
  input.assertLease();
  await context.assertSourceCurrent(state);
  const hashes = currentSourceHashes(state);
  const earlier = documentsOfFailedTurns(state);
  const failed = input.paths.flatMap((path) => {
    const contentHash = hashes.get(path);
    const attempts = (earlier.get(path)?.attempts ?? 0) + 1;
    return contentHash === undefined
      ? []
      : [[path, { contentHash, attempts, failureCode }] as const];
  });
  const { name, message, processStatus } = error as Error & { processStatus?: unknown };
  return completeConvergenceStage({
    sources: convergenceSourceObservation(context),
    artifacts: context.storage.artifacts,
    state,
    stage: input.stage,
    nextStage: "assessment",
    stageData: {
      normalizationBatch: null,
      normalizationReview: null,
      normalizationAcceptedCandidateId: null,
      ...settledStaleNormalization,
      normalizationFailedTurns: {
        ...Object.fromEntries(earlier),
        ...Object.fromEntries(failed),
      },
      ...(input.parkedSources === undefined ? {} : { parkedSources: input.parkedSources }),
    },
    proof: {
      status: "turn_failed",
      failureCode,
      paths: input.paths,
      failure: {
        name: name ?? null,
        message: typeof message === "string" ? message.slice(0, 8192) : null,
        processStatus: typeof processStatus === "string" ? processStatus : null,
      },
    },
  });
}
