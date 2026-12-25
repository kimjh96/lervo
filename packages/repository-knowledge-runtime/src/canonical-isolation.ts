import {
  canonicalJson,
  sha256,
  type KnowledgeConvergenceInput,
  type KnowledgeConvergenceStageResult,
} from "@lervo/repository-knowledge";

import { convergenceAssessmentSources } from "./assessment-scope.js";
import type { CanonicalAssessmentSource } from "./canonical-assessment-contract.js";
import type { CanonicalBatch } from "./canonical-review.js";
import {
  boundedReviewReasons,
  mergeParkedSources,
  obligationParkedSources,
  parkedPaths,
  type ParkedConvergenceSource,
} from "./convergence-parking.js";
import { completeConvergenceStage } from "./stage-receipt.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import { convergenceSourceObservation } from "./source-observation.js";
import {
  boundHeldSources,
  judgedSources,
  type JudgedSource,
} from "./convergence-progress-carry.js";

/** While the cursor is inside a rejected span, worksets hold at most `limit` sources. */
interface CanonicalIsolation {
  offset: number;
  end: number;
  limit: number;
}

export interface CanonicalRejection {
  rationale: string;
}

function isolation(state: KnowledgeConvergenceInput): CanonicalIsolation | null {
  const value = state.stageData.canonicalIsolation as Partial<CanonicalIsolation> | null;
  return value &&
    Number.isSafeInteger(value.offset) &&
    Number.isSafeInteger(value.end) &&
    Number.isSafeInteger(value.limit) &&
    value.limit! >= 1
    ? (value as CanonicalIsolation)
    : null;
}

/** Exact bytes of this obligation's sources whose recorded decision settled them. */
function coveredPaths(
  state: KnowledgeConvergenceInput,
  currentHash: (path: string) => string | undefined,
): Set<string> {
  const coverage = (state.stageData.canonicalCoverage ?? []) as Partial<JudgedSource>[];
  return new Set(
    coverage
      .filter((item) => currentHash(String(item.path)) === item.contentHash)
      .map((item) => String(item.path)),
  );
}

/** The sources no workset takes again: parked at their exact bytes, or settled by a decision. */
export function settledCanonicalPaths(
  sources: readonly { path: string; contentHash: string }[],
  parked: readonly ParkedConvergenceSource[],
  state: KnowledgeConvergenceInput,
): Set<string> {
  const hashes = new Map(sources.map((source) => [source.path, source.contentHash]));
  const currentHash = (path: string) => hashes.get(path);
  return new Set([
    ...parkedPaths(parked, "canonical", currentHash),
    ...coveredPaths(state, currentHash),
  ]);
}

/** Sources held back from an approved batch (ADR-0858) that still bind the current bytes. */
export function heldCanonicalSources(
  state: KnowledgeConvergenceInput,
  sources: readonly { path: string; contentHash: string }[],
): JudgedSource[] {
  return boundHeldSources(state.stageData.canonicalHeldSources, sources);
}

/**
 * ADR-0479: the next canonical workset skips parked sources whose bytes are unchanged, stops before
 * the next parked one, and stays within an active isolation span's halved limit. ADR-0858: it also
 * skips sources this obligation already settled, and a source held back from an approved batch is
 * judged alone; a workset stops before the next held one.
 */
export function canonicalWorksetWindow(
  sources: readonly CanonicalAssessmentSource[],
  offset: number,
  parked: readonly ParkedConvergenceSource[],
  state: KnowledgeConvergenceInput,
): { offset: number; maximumDocuments: number } {
  const skipped = settledCanonicalPaths(sources, parked, state);
  const held = new Set(heldCanonicalSources(state, sources).map((source) => source.path));
  let start = offset;
  while (start < sources.length && skipped.has(sources[start]!.path)) start++;
  if (start < sources.length && held.has(sources[start]!.path))
    return { offset: start, maximumDocuments: 1 };
  let next = start;
  while (
    next < sources.length &&
    !skipped.has(sources[next]!.path) &&
    !held.has(sources[next]!.path)
  )
    next++;
  const span = isolation(state);
  const limit = span !== null && start >= span.offset && start < span.end ? span.limit : Infinity;
  return { offset: start, maximumDocuments: Math.min(next - start, limit) };
}

/** The batch's sources its generator marked `needs_review`: decided by nothing in this batch. */
export function undecidedCanonicalPaths(batch: CanonicalBatch): Set<string> {
  return new Set(
    batch.assessment.decisions
      .filter((decision) => decision.disposition === "needs_review")
      .map((decision) => decision.path),
  );
}

/**
 * ADR-0858: where an approved batch leaves the cursor. Its generator's `needs_review` sources are
 * held back and the cursor stops at the first of them, so each is judged alone before the sources
 * after the batch; the sources the batch settled are skipped. Without held sources the cursor moves
 * past the batch. `held` names the sources whose decision settled nothing.
 */
export function approvedCanonicalAdvance(
  state: KnowledgeConvergenceInput,
  batch: CanonicalBatch,
  excluded: ReadonlySet<string> = new Set(),
): {
  held: ReadonlySet<string>;
  stageData: { canonicalOffset: number; canonicalHeldSources: JudgedSource[] };
} {
  const all = convergenceAssessmentSources(state);
  const undecided = undecidedCanonicalPaths(batch);
  const heldNow = batch.sources.filter(
    (source) => undecided.has(source.path) && !excluded.has(source.path),
  );
  const first = batch.sources.findIndex((source) => heldNow.includes(source));
  const offset = first < 0 ? batch.offset + batch.count : batch.offset + first;
  const merged = new Map(
    [...heldCanonicalSources(state, all), ...judgedSources(heldNow)].map((source) => [
      source.path,
      source,
    ]),
  );
  return {
    held: new Set(heldNow.map((source) => source.path)),
    stageData: { canonicalOffset: offset, canonicalHeldSources: [...merged.values()] },
  };
}

/**
 * After the bounded feedback retry, a rejected multi-source batch is halved at the same offset so
 * the reviewer judges smaller worksets. A rejected single source is parked, and the cursor moves
 * past it. Under ADR-0561 a single source its generator marked `needs_review` is parked the same
 * way, as Lervo debt with the generator's and the reviewer's reasons, never as an owner decision.
 */
export async function isolateRejectedCanonicalBatch(input: {
  context: ConvergenceRuntimeContext;
  state: KnowledgeConvergenceInput;
  batch: CanonicalBatch;
  rejection: CanonicalRejection;
  attempts: number;
}): Promise<KnowledgeConvergenceStageResult> {
  const { batch, state } = input;
  const assessmentHash = sha256(canonicalJson(batch.assessment));
  const common = {
    sources: convergenceSourceObservation(input.context),
    artifacts: input.context.storage.artifacts,
    state,
    stage: "canonical_review" as const,
  };
  if (batch.sources.length > 1) {
    const limit = Math.max(1, Math.floor(batch.sources.length / 2));
    return completeConvergenceStage({
      ...common,
      nextStage: "assessment",
      stageData: {
        canonicalBatch: null,
        canonicalApproval: null,
        canonicalReviewRetry: null,
        canonicalIsolation: {
          offset: batch.offset,
          end: batch.offset + batch.count,
          limit,
          sources: judgedSources(batch.sources),
        },
      },
      proof: { status: "review_rejected_isolating", assessmentHash, limit },
    });
  }
  const source = batch.sources[0]!;
  const decision = batch.assessment.decisions.find((item) => item.path === source.path);
  const parked: ParkedConvergenceSource = {
    stage: "canonical",
    path: source.path,
    contentHash: source.contentHash,
    reason: "review_rejected",
    attempts: input.attempts,
    reasons: boundedReviewReasons([
      ...(decision?.disposition === "needs_review" ? [decision.rationale] : []),
      input.rejection.rationale,
    ]),
  };
  const end = batch.offset + batch.count;
  return completeConvergenceStage({
    ...common,
    nextStage: "normalization_generation",
    stageData: {
      canonicalOffset: end,
      canonicalBatch: null,
      canonicalApproval: null,
      canonicalReviewRetry: null,
      parkedSources: mergeParkedSources(obligationParkedSources(state), [parked]),
    },
    proof: {
      status: "source_parked",
      assessmentHash,
      source: { path: source.path, contentHash: source.contentHash },
      reason: parked.reason,
    },
  });
}
