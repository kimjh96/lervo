// How a normalization batch that cannot be applied leaves the pipeline, so the next one can go on.
import {
  KnowledgeStageBrokenLinkError,
  type DocumentNormalizationCandidate,
  type KnowledgeConvergenceInput,
  type KnowledgeConvergenceStageResult,
} from "@lervo/repository-knowledge";

import {
  assessmentRemains,
  stageAfterNormalizationTurn,
} from "./assessment-normalization-turns.js";
import { convergenceHeldPaths, heldPathProof } from "./convergence-path-hold.js";
import { assertConvergenceDelegation } from "./delegation.js";
import type { NormalizationBatch } from "./normalization-generation.js";
import { admitPendingNormalization, chooseNormalizationWork } from "./normalization-pending.js";
import {
  normalizationRejections,
  recordNormalizationLinkRejections,
  recordNormalizationVerificationRejections,
} from "./normalization-rejection.js";
import { settledStaleNormalization } from "./normalization-stale.js";
import { convergenceSourceObservation } from "./source-observation.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import { completeConvergenceStage } from "./stage-receipt.js";
import { verifyConvergenceEffect } from "./stage-verification.js";
import {
  VERIFICATION_FAILED,
  verificationFailureFromEvidence,
} from "./verification-failure-status.js";
import type { ConvergenceAssignmentAuthority } from "./workforce.js";

const MAXIMUM_PROOF_LINKS = 20;

const releasedBatch = {
  normalizationBatch: null,
  normalizationAcceptedCandidateId: null,
  normalizationReview: null,
  ...settledStaleNormalization,
} as const;

function nextBatch(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  stageData: Record<string, unknown>,
  proof: Record<string, unknown>,
): Promise<KnowledgeConvergenceStageResult> {
  return completeConvergenceStage({
    sources: convergenceSourceObservation(context),
    artifacts: context.storage.artifacts,
    state,
    stage: "normalization_apply",
    nextStage: stageAfterNormalizationTurn(state, "normalization_generation"),
    stageData: { ...releasedBatch, ...stageData },
    proof,
  });
}

/**
 * Settles an apply whose bytes were rolled back because the repository refuses the batch: it broke
 * links, or verification fails with it and passes without it. That shows the failure needs the
 * batch, not whether the rewrite or Lervo's apply is wrong (ADR-0920). Its documents regenerate
 * with the reason until their bounded attempts run out and are then parked; convergence moves on
 * either way. Any other failure is thrown again.
 */
export async function settleRefusedNormalization(input: {
  context: ConvergenceRuntimeContext;
  state: KnowledgeConvergenceInput;
  authority: ConvergenceAssignmentAuthority;
  batch: NormalizationBatch;
  candidate: DocumentNormalizationCandidate;
  error: unknown;
}): Promise<KnowledgeConvergenceStageResult> {
  const { context, state, authority, batch, candidate, error } = input;
  const rejected = (
    normalizationRejections: ReturnType<typeof recordNormalizationLinkRejections>,
    proof: Record<string, unknown>,
  ) =>
    nextBatch(
      context,
      state,
      {
        normalizationCursor: batch.paths.at(-1) ?? "",
        normalizationRejected: null,
        normalizationRejections,
      },
      proof,
    );
  if (error instanceof KnowledgeStageBrokenLinkError)
    return rejected(
      recordNormalizationLinkRejections(normalizationRejections(state), candidate, error.links),
      { status: "broken_links_rejected", links: error.links.slice(0, MAXIMUM_PROOF_LINKS) },
    );
  if (failureCode(error) !== VERIFICATION_FAILED) throw error;
  let verification: string[];
  try {
    verification = await verifyConvergenceEffect(context, authority, state.baseline.policyHash);
  } catch (current) {
    // The repository fails its own verification without the batch, so the batch is not to blame.
    if (failureCode(current) === VERIFICATION_FAILED) throw error;
    throw current;
  }
  const evidenceHash = (error as { dependencyHash?: unknown }).dependencyHash;
  const failure = await verificationFailureFromEvidence(context.storage.artifacts, evidenceHash);
  return rejected(
    recordNormalizationVerificationRejections(normalizationRejections(state), candidate, failure),
    { status: "verification_rejected", failure, evidenceHash, verification },
  );
}

/**
 * Leaves a batch another writer holds and goes on with the documents that are free, or returns
 * null to let the claim decide. It leaves only when the claim would be refused and a source of the
 * batch is held, because generation then keeps that source out until the holder ends and the same
 * batch cannot come straight back. While assessments remain it always leaves, because the next
 * workset comes before that batch can return (ADR-0958).
 */
export async function leaveHeldNormalization(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  batch: NormalizationBatch,
  writePaths: readonly string[],
): Promise<KnowledgeConvergenceStageResult | null> {
  const repositoryRoot = context.storage.paths.repositoryRoot;
  const held = await convergenceHeldPaths({
    repositoryRoot,
    obligationId: state.obligationId,
    paths: [...new Set([...writePaths, ...batch.paths])],
  });
  const heldIn = (paths: readonly string[]) => held.some(({ path }) => paths.includes(path));
  if (!heldIn(writePaths)) return null;
  const leave = () =>
    nextBatch(context, state, {}, { status: "batch_held", heldPaths: heldPathProof(held) });
  if (assessmentRemains(state)) return leave();
  if (!heldIn(batch.paths)) return null;
  const delegation = await assertConvergenceDelegation({
    repositoryRoot,
    projectId: state.baseline.projectId,
    expectedHash: state.baseline.delegationHash,
    provider: context.provider,
  });
  const { admission } = await admitPendingNormalization(context, state);
  const work = await chooseNormalizationWork({
    repositoryRoot,
    state,
    normalizationRoots: delegation.normalizationRoots,
    ...admission,
  });
  return work.free ? leave() : null;
}

function failureCode(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code;
}
