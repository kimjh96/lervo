import { assertCanonicalReviewContextCurrent } from "@lervo/repository-context";
import type { KnowledgeConvergenceInput } from "@lervo/repository-knowledge";

import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import type { ConvergenceSourceCapture } from "./source-capture.js";
import { convergenceSourceObservation } from "./source-observation.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";

/** Effect fence: a complete capture taken now. */
export function assertConvergenceSourceExact(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
): void {
  assertNotCancelled(context);
  const sources = convergenceSourceObservation(context);
  assertObservedSource(context, state, sources.exact(state.baseline.policyHash));
}

/** Decision check: a validated observation may answer; the next exact fence guards the effect. */
export async function assertConvergenceSourceCurrent(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
): Promise<void> {
  assertNotCancelled(context);
  const sources = convergenceSourceObservation(context);
  const observed = await sources.current(state.baseline.policyHash);
  // The work may have been cancelled while the capture let other work run.
  assertNotCancelled(context);
  assertObservedSource(context, state, observed);
}

function assertNotCancelled(context: ConvergenceRuntimeContext): void {
  if (context.signal.aborted) throw new KnowledgeConvergenceRuntimeError("knowledge_cancelled");
}

function assertObservedSource(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  observed: ConvergenceSourceCapture,
): void {
  if (observed.snapshotHash !== state.snapshotHash)
    throw new KnowledgeConvergenceRuntimeError("source_bytes_changed");
  const bindings = [
    ...((
      state.stageData.candidateReview as
        { context?: { path: string; contentHash: string }[] } | undefined
    )?.context ?? []),
    ...((
      state.stageData.normalizationReview as
        { context?: { path: string; contentHash: string }[] } | undefined
    )?.context ?? []),
    ...((
      state.stageData.canonicalBatch as
        { context?: { path: string; contentHash: string }[] } | undefined
    )?.context ?? []),
  ];
  assertCanonicalReviewContextCurrent(context.storage.paths.repositoryRoot, bindings);
}
