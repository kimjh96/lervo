import type { AssignmentPathRefusal } from "@lervo/agent-workforce";

import {
  assessmentRemains,
  NORMALIZATION_TURN_SKIP,
  skipNormalizationTurn,
} from "./assessment-normalization-turns.js";
import { admittedBackgroundContext, backgroundProviderOptions } from "./background-provider.js";
import { assertConvergenceDelegation } from "./delegation.js";
import {
  compileConfiguredDocumentNormalizationCandidateObserved,
  DocumentNormalizationAnswerRefusedError,
  convergenceInputArtifactHash,
  markDocumentNormalizationCallRefused,
  storeDocumentNormalizationCandidate,
  type DocumentNormalizationReviewFeedback,
  type KnowledgeConvergenceInput,
  type KnowledgeConvergenceStageResult,
  type RepositoryDocumentNormalizationCompiler,
} from "@lervo/repository-knowledge";
import { createProcessDocumentNormalizationCompiler } from "@lervo/repository-knowledge-compiler";
import { completeConvergenceStage, waitingConvergenceStage } from "./stage-receipt.js";
import { withConvergenceAssignment, type ConvergenceAssignmentAuthority } from "./workforce.js";
import { pathWithinConvergenceRoots } from "./delegation.js";
import { convergenceSourceBytes } from "./source-capture.js";
import { withKnowledgeProviderAdmission } from "./provider-call.js";
import { selectNormalizationBatchWithinCallBudget } from "./normalization-batch-selection.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import {
  NORMALIZATION_OUTSIDE_DELEGATION,
  normalizationScopeGap,
} from "./normalization-scope-gap.js";
import type { ParkedConvergenceSource } from "./convergence-parking.js";
import { heldPathProof } from "./convergence-path-hold.js";
import { chooseNormalizationTurn } from "./normalization-batch-carry.js";
import { admitPendingNormalization } from "./normalization-pending.js";
import { packNormalizationDocuments } from "./normalization-packing.js";
import {
  normalizationDocumentLimit,
  normalizationGenerationBatchId,
} from "./normalization-generation-budget.js";
import { normalizationGenerationCalls } from "./normalization-batch-calls.js";
import { measuredKnowledgeCall, knowledgeCallUnmeasured } from "./knowledge-call-usage.js";
import {
  normalizationCostKey,
  normalizationLearnedLimit,
} from "./normalization-cost-controller.js";
import { paceNormalization } from "./normalization-pacing.js";
import { recentlyChangedDocuments } from "./recently-changed-documents.js";
import { convergenceSourceObservation } from "./source-observation.js";
import { isUpgradePreemption } from "./upgrade-preemption.js";
import { normalizationMayRewrite } from "./normalization-protected-paths.js";
import { normalizationTurn } from "./normalization-failed-turn.js";
import { settleRefusedAnswer } from "./normalization-answer-settlement.js";

/** The stage name of a generation call in its usage record. */
const NORMALIZATION_GENERATION = "normalization_generation";

export interface NormalizationBatch {
  candidateId: string;
  batchId: string;
  paths: string[];
  generatedInputHash: string;
  maximumCalls: number;
  costKey?: string;
  /** ADR-0992: how many obligations in a row took this batch over; absent on a new one. */
  carriedTurns?: number;
}

/**
 * ADR-0752: a call refused before the provider, such as one past the turn's quantum, is not a
 * rejected answer, so the compiler does not split its shard into calls outside the quantum. Neither
 * is a call whose usage could not be recorded: more calls would go unrecorded too.
 */
function mayAskAgainInParts(reachedProvider: boolean, error: unknown): boolean {
  return reachedProvider && !knowledgeCallUnmeasured(error);
}

/** The reasons a review gave for each of `paths` that is made again. */
function feedbackFor<Reasons>(
  paths: readonly string[],
  regenerate: ReadonlyMap<string, Reasons>,
): Map<string, Reasons> {
  return new Map(
    paths.flatMap((path) => {
      const reasons = regenerate.get(path);
      return reasons === undefined ? [] : [[path, reasons] as const];
    }),
  );
}

export async function generateNormalizationBatch(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  assertLease: () => void,
): Promise<KnowledgeConvergenceStageResult> {
  const root = context.storage.paths.repositoryRoot;
  const { inspection, admission, unassessed, putOff } = await admitPendingNormalization(
    context,
    state,
  );
  // ADR-0958: while assessments remain, a turn without a batch goes to the next workset.
  const skipTurn = (reason: string, proof: Record<string, unknown> = {}) =>
    skipNormalizationTurn({
      context,
      state,
      parkedSources: admission.parked,
      reason,
      proof: { ...proof, unassessedDocuments: unassessed, failedTurnDocuments: putOff },
    });
  const waitOrTakeTurns = (reason: string, dependency: unknown) =>
    assessmentRemains(state)
      ? skipTurn(reason, { dependency })
      : waitingConvergenceStage({
          artifacts: context.storage.artifacts,
          state,
          reason,
          dependency,
        });
  if (!admission.fresh.length && !admission.regenerate.size) {
    if (assessmentRemains(state)) return skipTurn(NORMALIZATION_TURN_SKIP.noDocumentReady);
    // ADR-0479: parked documents never hold the pipeline; later stages still run.
    return completeConvergenceStage({
      sources: convergenceSourceObservation(context),
      artifacts: context.storage.artifacts,
      state,
      stage: "normalization_generation",
      nextStage: "normalization_review",
      stageData: { normalizationBatch: null, parkedSources: admission.parked },
      proof: {
        status: admission.parked.length ? "remaining_documents_parked" : "already_current",
        inspection,
        parkedSources: admission.parked.map(({ path, contentHash }) => ({ path, contentHash })),
      },
    });
  }
  // ADR-1161: before any call, so a full backlog costs none.
  const paced = await paceNormalization({
    context,
    state,
    waitingDocuments: admission.fresh.length + admission.regenerate.size,
    parkedSources: admission.parked,
    skipTurn,
  });
  if (paced !== null) return paced;
  const delegation = await assertConvergenceDelegation({
    repositoryRoot: root,
    projectId: state.baseline.projectId,
    expectedHash: state.baseline.delegationHash,
    provider: context.provider,
  });
  const work = await chooseNormalizationTurn({
    repositoryRoot: root,
    state,
    normalizationRoots: delegation.normalizationRoots,
    recentChanges: await recentlyChangedDocuments(root, new Date()),
    ...admission,
  });
  if (!work.paths.length)
    return waitOrTakeTurns(
      NORMALIZATION_OUTSIDE_DELEGATION,
      normalizationScopeGap(state, work.admitted),
    );
  if (!work.free && assessmentRemains(state))
    return skipTurn(NORMALIZATION_TURN_SKIP.documentsHeld, { heldPaths: heldPathProof(work.held) });
  const admittedContext = await admittedBackgroundContext(context);
  const compiler = await createProcessDocumentNormalizationCompiler({
    ...backgroundProviderOptions(admittedContext),
    timeoutMs: 600_000,
  });
  const sizes = new Map<string, number>();
  const packed = packNormalizationDocuments({
    paths: work.paths,
    maximumDocuments: work.regenerating ? 1 : delegation.resourceCeilings.maximumDocuments,
    maximumBytes: delegation.resourceCeilings.maximumSourceBytes,
    size: (path) => {
      const size = convergenceSourceBytes(root, path).byteLength;
      sizes.set(path, size);
      return size;
    },
  });
  const costKey = normalizationCostKey(
    compiler.descriptor,
    Math.max(0, ...packed.map((path) => sizes.get(path)!)),
  );
  const documentLimit = normalizationDocumentLimit(
    state,
    await normalizationLearnedLimit(root, costKey, delegation.resourceCeilings.maximumDocuments),
  );
  // A regeneration carries one document's reasons, so its review isolates that document.
  const selected = packed.slice(0, work.regenerating ? 1 : documentLimit);
  if (
    !selected.length ||
    normalizationGenerationCalls(delegation.resourceCeilings.maximumProviderCalls) < 1
  )
    return waitOrTakeTurns("knowledge_authority_unavailable", {
      kind: "normalization_scope",
      snapshotHash: state.snapshotHash,
      delegationHash: state.baseline.delegationHash,
    });
  const bounded = await selectNormalizationBatchWithinCallBudget({
    repositoryRoot: root,
    paths: selected,
    compiler,
    maximumSourceBytes: delegation.resourceCeilings.maximumSourceBytes,
    maximumProviderCalls: delegation.resourceCeilings.maximumProviderCalls,
  });
  if (bounded.length === 0)
    return waitOrTakeTurns(
      "knowledge_authority_unavailable",
      normalizationScopeGap(state, selected),
    );
  return normalizationTurn({
    context,
    state,
    stage: "normalization_generation",
    paths: bounded,
    parkedSources: admission.parked,
    assertLease,
    run: () =>
      withConvergenceAssignment({
        storage: context.storage,
        provider: admittedContext.provider,
        stage: "normalization_generation",
        role: "generator",
        state,
        paths: bounded,
        assertLease,
        run: (authority) =>
          generate(admittedContext, state, bounded, authority, compiler, {
            feedback: feedbackFor(bounded, admission.regenerate),
            parkedSources: admission.parked,
            held: work.held,
            costKey,
            carriedTurns: work.carriedTurns,
            recentChangesRead: work.recentChangesRead,
          }),
      }),
  });
}

async function generate(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  paths: string[],
  authority: ConvergenceAssignmentAuthority,
  compiler: RepositoryDocumentNormalizationCompiler,
  regeneration: {
    feedback: ReadonlyMap<string, DocumentNormalizationReviewFeedback>;
    parkedSources: ParkedConvergenceSource[];
    held: AssignmentPathRefusal[];
    costKey: string;
    carriedTurns: number;
    recentChangesRead: boolean;
  },
): Promise<KnowledgeConvergenceStageResult> {
  const root = context.storage.paths.repositoryRoot;
  const ceilings = authority.delegation.resourceCeilings;
  const selected: string[] = [];
  let bytes = 0;
  for (const path of paths) {
    if (
      !pathWithinConvergenceRoots(path, authority.delegation.normalizationRoots) ||
      !normalizationMayRewrite(path)
    )
      continue;
    const size = convergenceSourceBytes(root, path).byteLength;
    if (selected.length >= ceilings.maximumDocuments || bytes + size > ceilings.maximumSourceBytes)
      continue;
    selected.push(path);
    bytes += size;
  }
  const generationCalls = normalizationGenerationCalls(ceilings.maximumProviderCalls);
  if (!selected.length || generationCalls < 1)
    return waitingConvergenceStage({
      artifacts: context.storage.artifacts,
      state,
      reason: "knowledge_authority_unavailable",
      dependency: {
        kind: "normalization_scope",
        snapshotHash: state.snapshotHash,
        delegationHash: state.baseline.delegationHash,
      },
    });
  const attempts = selected.flatMap((path) => {
    const feedback = regeneration.feedback.get(path);
    return feedback === undefined ? [] : [[path, feedback.attempt] as const];
  });
  const batchId = normalizationGenerationBatchId(state, selected, attempts);
  // ADR-0587: a call abandoned for an upgrade stops the whole compilation. Without this, the
  // compiler retries a multi-document shard one document at a time, and its elapsed or call
  // ceiling can fail the stage instead of deferring it.
  const preemption = new AbortController();
  const normalize: NonNullable<
    RepositoryDocumentNormalizationCompiler["normalizeObserved"]
  > = async (envelope, signal, options) => {
    let reachedProvider = false;
    try {
      // The review keeps its own calls of the batch; fallback calls spend from the rest.
      return await withKnowledgeProviderAdmission({
        budget: { batchId, maximumCalls: generationCalls },
        // ADR-0752: a split retry spends the batch budget, not the turn's call.
        retry: options?.retry === true,
        context,
        state,
        authority,
        run: (admissionObservationHash, currentSignal) => {
          reachedProvider = true;
          return measuredKnowledgeCall({
            context,
            state,
            authority,
            task: NORMALIZATION_GENERATION,
            admissionObservationHash,
            // The call reads only the documents it rewrites, which the batch's receipt names.
            contextDocuments: [],
            call: () =>
              compiler.normalizeObserved!(envelope, AbortSignal.any([signal, currentSignal])),
          });
        },
      });
    } catch (error) {
      if (isUpgradePreemption(error)) preemption.abort(error);
      if (!mayAskAgainInParts(reachedProvider, error)) markDocumentNormalizationCallRefused(error);
      throw error;
    }
  };
  const wrapped: RepositoryDocumentNormalizationCompiler = {
    descriptor: compiler.descriptor,
    normalizeObserved: normalize,
    normalize: async (envelope, signal) => (await normalize(envelope, signal)).response,
  };
  let compilation: Awaited<
    ReturnType<typeof compileConfiguredDocumentNormalizationCandidateObserved>
  >;
  try {
    compilation = await compileConfiguredDocumentNormalizationCandidateObserved({
      repositoryRoot: root,
      compiler: wrapped,
      signal: AbortSignal.any([context.signal, preemption.signal]),
      sourcePaths: selected,
      ...(attempts.length ? { reviewFeedback: regeneration.feedback } : {}),
      ceilings: {
        maximumSourceBytes: ceilings.maximumSourceBytes,
        maximumProviderCalls: generationCalls,
        maximumElapsedMilliseconds: 25 * 60_000,
      },
    });
  } catch (error) {
    // Whatever a concurrent shard reported after the abandonment, the stage defers for the upgrade.
    if (preemption.signal.aborted && !context.signal.aborted) throw preemption.signal.reason;
    if (!(error instanceof DocumentNormalizationAnswerRefusedError)) throw error;
    await authority.assertCurrent();
    await context.assertSourceCurrent(state);
    return settleRefusedAnswer(context, state, error);
  }
  await authority.assertCurrent();
  context.assertSourceExact(state);
  await storeDocumentNormalizationCandidate({
    repositoryRoot: root,
    candidate: compilation.candidate,
  });
  context.sourceObservation?.noteChange();
  const batch: NormalizationBatch = {
    candidateId: compilation.candidate.candidateId,
    batchId,
    paths: selected,
    generatedInputHash: convergenceInputArtifactHash(state),
    maximumCalls: ceilings.maximumProviderCalls,
    costKey: regeneration.costKey,
    ...(regeneration.carriedTurns > 0 ? { carriedTurns: regeneration.carriedTurns } : {}),
  };
  return completeConvergenceStage({
    sources: convergenceSourceObservation(context),
    artifacts: context.storage.artifacts,
    state,
    stage: "normalization_generation",
    nextStage: "normalization_review",
    stageData: { normalizationBatch: batch, parkedSources: regeneration.parkedSources },
    proof: {
      batch,
      regenerationAttempts: attempts,
      recentChangesRead: regeneration.recentChangesRead,
      ...(regeneration.held.length ? { heldPaths: heldPathProof(regeneration.held) } : {}),
      resourceObservation: compilation.resourceObservation,
      generatorAgentId: authority.agent.agentId,
      assignmentId: authority.assignment.assignmentId,
    },
  });
}
