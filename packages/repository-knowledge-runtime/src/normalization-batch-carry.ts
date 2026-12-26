// ADR-0992: a finished rewrite nobody reviewed yet gets its review from the obligation that follows.
import type {
  KnowledgeConvergenceBaseline,
  KnowledgeConvergenceInput,
  KnowledgeConvergenceStageResult,
} from "@lervo/repository-knowledge";

import { assessmentRemains, pathsAwaitingAssessment } from "./assessment-normalization-turns.js";
import { obligationParkedSources } from "./convergence-parking.js";
import { currentSourceHashes, normalizationBatchPaths } from "./normalization-failed-turn.js";
import { chooseNormalizationWork, type NormalizationWork } from "./normalization-pending.js";
import type { NormalizationSemanticDecision } from "./normalization-review.js";
import { convergenceSourceObservation } from "./source-observation.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import { completeConvergenceStage } from "./stage-receipt.js";

/**
 * How many obligations in a row may take over one finished batch. A batch whose review never ends
 * would otherwise go before the assessment of every obligation that follows.
 */
const MAXIMUM_CARRIED_NORMALIZATION_TURNS = 3;

/** The documents of a finished batch, by the bytes it rewrote, and how often it was taken over. */
interface CarriedNormalization {
  documents: { path: string; contentHash: string }[];
  turns: number;
}

/** A generation ran in this obligation, so whatever it was handed had its turn. */
function generationRan(state: KnowledgeConvergenceInput): boolean {
  return state.receipts.some((receipt) => receipt.stage === "normalization_generation");
}

function handedOver(state: KnowledgeConvergenceInput): CarriedNormalization | null {
  return (state.stageData.carriedNormalization as CarriedNormalization | null | undefined) ?? null;
}

/** The batch the obligation finished and did not settle; what its review rejected is left out. */
function finishedBatch(state: KnowledgeConvergenceInput): CarriedNormalization | null {
  const paths = normalizationBatchPaths(state);
  if (paths.length === 0) return null;
  const hashes = currentSourceHashes(state);
  const review = state.stageData.normalizationReview as
    { decisions: NormalizationSemanticDecision[] } | null | undefined;
  const rejected = new Set(
    (review?.decisions ?? [])
      .filter((decision) => decision.decision === "reject")
      .map((decision) => decision.sourceContentHash),
  );
  const batch = state.stageData.normalizationBatch as { carriedTurns?: number };
  return {
    documents: paths.flatMap((path) => {
      const contentHash = hashes.get(path);
      return contentHash === undefined || rejected.has(contentHash) ? [] : [{ path, contentHash }];
    }),
    turns: batch.carriedTurns ?? 0,
  };
}

/**
 * What the successor of `predecessor` takes over: the unchanged documents of the batch it finished,
 * or of the one it was handed and never reached, under the same policy and delegation. The rewrite
 * itself stays in the answer cache of its documents; an approval is not handed over.
 */
export function carriedNormalization(
  predecessor: KnowledgeConvergenceInput,
  baseline: KnowledgeConvergenceBaseline,
): CarriedNormalization | null {
  if (
    predecessor.baseline.policyHash !== baseline.policyHash ||
    predecessor.baseline.delegationHash !== baseline.delegationHash
  )
    return null;
  const batch = generationRan(predecessor) ? finishedBatch(predecessor) : handedOver(predecessor);
  if (batch === null || batch.turns >= MAXIMUM_CARRIED_NORMALIZATION_TURNS) return null;
  const hashes = new Map(baseline.sources.map((source) => [source.path, source.contentHash]));
  const documents = batch.documents.filter(
    ({ path, contentHash }) => hashes.get(path) === contentHash,
  );
  return documents.length === 0 ? null : { documents, turns: batch.turns };
}

/** The handed-over batch until this obligation's first generation, with its unchanged documents. */
function awaitedNormalization(state: KnowledgeConvergenceInput): CarriedNormalization | null {
  const carried = generationRan(state) ? null : handedOver(state);
  if (carried === null) return null;
  const hashes = currentSourceHashes(state);
  const awaiting = pathsAwaitingAssessment(state, obligationParkedSources(state));
  const documents = carried.documents.filter(
    ({ path, contentHash }) => hashes.get(path) === contentHash && !awaiting.has(path),
  );
  return documents.length === 0 ? null : { ...carried, documents };
}

/**
 * Hands the turn to normalization before the first assessment when a finished batch waits for its
 * review. Assessment gets the turn back after that one batch, whatever becomes of it. With nothing
 * left to assess, no turn would come back to the canonical stages and their receipts would never be
 * written; there the ordinary order reaches the batch without another assessment call before it.
 */
export async function giveTurnToCarriedNormalization(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
): Promise<KnowledgeConvergenceStageResult | null> {
  if (!assessmentRemains(state)) return null;
  const carried = awaitedNormalization(state);
  if (carried === null) return null;
  return completeConvergenceStage({
    sources: convergenceSourceObservation(context),
    artifacts: context.storage.artifacts,
    state,
    stage: "assessment",
    nextStage: "normalization_generation",
    stageData: {},
    proof: { status: "turn_given_to_carried_batch", ...carried },
  });
}

/**
 * Chooses the documents of the next batch, those of a handed-over batch first while one of them is
 * admitted and free. `carriedTurns` counts the obligations that took this batch over; 0 is new.
 */
export async function chooseNormalizationTurn(
  input: Parameters<typeof chooseNormalizationWork>[0],
): Promise<NormalizationWork & { carriedTurns: number }> {
  const carried = awaitedNormalization(input.state);
  if (carried !== null) {
    const paths = new Set(carried.documents.map(({ path }) => path));
    const work = await chooseNormalizationWork({
      ...input,
      fresh: input.fresh.filter((path) => paths.has(path)),
      regenerate: new Map([...input.regenerate].filter(([path]) => paths.has(path))),
    });
    if (work.free) return { ...work, carriedTurns: carried.turns + 1 };
  }
  return { ...(await chooseNormalizationWork(input)), carriedTurns: 0 };
}
