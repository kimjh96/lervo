import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  writerEventSchemaVersion,
  knowledgeMaintenanceEventSchemaVersion,
} from "@lervo/event-contract";
import {
  sha256,
  stableId,
  DOCUMENT_FRESHNESS_ASSESSMENT_CONTRACT,
  documentFreshnessDependencyDigest,
  answeredCodeNames,
  answeredQuestions,
  carriedFreshnessQuestions,
  readSettledFreshnessAnswers,
  type SettledFreshnessAnswer,
  type DocumentFreshnessAssessmentV1,
  type DocumentFreshnessCandidateV1,
  type DocumentFreshnessRejection,
} from "@lervo/repository-knowledge";
import type { FreshnessGenerationContext } from "./freshness-generation.js";
import { reviewOverPages, type FreshnessAssessmentVerdict } from "./freshness-assessment-review.js";
import { freshnessDependenciesCurrent } from "./freshness-dependencies.js";
import type { FreshnessEvidenceBundleV1 } from "./freshness-evidence-bundle.js";
import { writeFreshnessCandidate } from "./freshness-state-store.js";
import { recordFreshnessAssessment } from "./freshness-assessment-record.js";
import { recordFreshnessRejection, recordFreshnessCandidateOutcome } from "./freshness-events.js";
import { freshnessGit } from "./freshness-git-evidence.js";
import { freshnessRequestBytesBound } from "./freshness-request-bound.js";
import { freshnessRequestPages } from "./freshness-request-pages.js";
import type { RecordFreshnessSpend } from "./freshness-spend-record.js";

async function documentCurrent(
  context: FreshnessGenerationContext,
  candidate: DocumentFreshnessCandidateV1,
): Promise<boolean> {
  return readFile(resolve(context.storage.paths.repositoryRoot, candidate.documentPath))
    .then((bytes) => sha256(bytes) === candidate.sourceHash)
    .catch(() => false);
}

export async function settleFreshnessAssessment(input: {
  context: FreshnessGenerationContext;
  candidate: DocumentFreshnessCandidateV1;
  revision: string;
  reviewerIdentity: string;
}): Promise<DocumentFreshnessCandidateV1> {
  const { context, candidate } = input;
  const dependency = candidate.dependencyWitness;
  if (
    dependency === undefined ||
    !(await documentCurrent(context, candidate)) ||
    !(await freshnessDependenciesCurrent(context.storage.paths.repositoryRoot, dependency))
  )
    return candidate;
  const root = context.storage.paths.repositoryRoot;
  // ADR-1066, ADR-1125: the store keeps one assessment per document, so this one carries the
  // earlier answers.
  const earlier = await readSettledFreshnessAnswers(root);
  // Without them this one would drop what they answered, so the candidate waits as it is.
  if (earlier === null) return candidate;
  const carriedQuestions = carriedFreshnessQuestions(
    dependency.question,
    answeredQuestions(earlier, candidate.documentPath, candidate.sourceHash),
  );
  const answeredNames = [
    ...new Set([
      ...answeredCodeNames(earlier, candidate.documentPath, candidate.sourceHash),
      ...(dependency.removedNames ?? []),
    ]),
  ].sort();
  const assessment: DocumentFreshnessAssessmentV1 = {
    schemaVersion: 1,
    documentPath: candidate.documentPath,
    documentHash: candidate.sourceHash,
    ...(answeredNames.length === 0 ? {} : { answeredNames }),
    ...(carriedQuestions.length === 0 ? {} : { answeredQuestions: carriedQuestions }),
    assessedRevision: input.revision,
    assessedAt: context.now().toISOString(),
    dependency,
    dependencyDigest: documentFreshnessDependencyDigest(dependency),
    evidenceBundleHash: candidate.bundleHash,
    reviewerIdentity: input.reviewerIdentity,
    verificationContractHash: DOCUMENT_FRESHNESS_ASSESSMENT_CONTRACT,
    outcome: "verified_no_change",
  };
  const receiptHash = await recordFreshnessAssessment({
    storage: context.storage,
    findingDigest: candidate.findingDigest,
    assessment,
  });
  if (receiptHash === null) return candidate;
  const next = {
    ...candidate,
    state: "verified" as const,
    assessmentReceiptHash: receiptHash,
    updatedAt: assessment.assessedAt,
  };
  await writeFreshnessCandidate(context.storage.paths.repositoryRoot, next);
  return next;
}

/** Settles `candidate` as `state` with `rejection`, stored and recorded as a rejection. */
async function rejectFreshnessCandidate(
  context: FreshnessGenerationContext,
  candidate: DocumentFreshnessCandidateV1,
  state: "rejected" | "superseded",
  rejection: DocumentFreshnessRejection,
): Promise<DocumentFreshnessCandidateV1> {
  const next = { ...candidate, state, rejection, updatedAt: context.now().toISOString() };
  await writeFreshnessCandidate(context.storage.paths.repositoryRoot, next);
  recordFreshnessRejection({
    storage: context.storage,
    candidate: next,
    occurredAt: next.updatedAt,
  });
  return next;
}

/**
 * Rejects a no-change answer its review did not settle: the document or its evidence moved, the
 * review disagreed, or an agreement came in over budget, which is unavailable and never a
 * disagreement. ADR-1119: a disagreement keeps the reviewer's reason.
 */
function rejectReviewedAnswer(
  context: FreshnessGenerationContext,
  candidate: DocumentFreshnessCandidateV1,
  verdict: FreshnessAssessmentVerdict,
  current: boolean,
): Promise<DocumentFreshnessCandidateV1> {
  const reviewed = verdict.agrees
    ? candidate
    : { ...candidate, reviewDisagreement: verdict.explanation };
  if (!current)
    return rejectFreshnessCandidate(context, reviewed, "superseded", {
      reasonCode: "source_changed",
      rejectorKind: "deterministic",
      contestedHunkIds: [],
    });
  return rejectFreshnessCandidate(context, reviewed, "rejected", {
    reasonCode: verdict.agrees ? "freshness_budget_exhausted" : "cross_check_disagreement",
    rejectorKind: verdict.agrees ? "budget" : "cross_check",
    contestedHunkIds: [],
  });
}

/**
 * ADR-1119: what the independent review is asked about. An earlier reviewer's reasons are evidence
 * for the new answer only: this review judges the document from the same evidence by itself.
 */
function reviewedEvidence(page: FreshnessEvidenceBundleV1): FreshnessEvidenceBundleV1 {
  const { regeneration: _earlier, ...evidence } = page;
  return evidence;
}

/** The assessment already recorded for the candidate's exact document and dependency bytes. */
function recordedAssessment(
  settled: readonly SettledFreshnessAnswer[],
  candidate: DocumentFreshnessCandidateV1,
) {
  return settled.find(
    (record) =>
      record.assessment.documentPath === candidate.documentPath &&
      record.assessment.documentHash === candidate.sourceHash &&
      candidate.dependencyWitness !== undefined &&
      record.assessment.dependencyDigest ===
        documentFreshnessDependencyDigest(candidate.dependencyWitness),
  );
}

/** ADR-0791, ADR-1025: a review's progress, kept on the candidate, which is charged for it. */
function freshnessReviewProgress(
  context: FreshnessGenerationContext,
  candidate: DocumentFreshnessCandidateV1,
  recordSpend: RecordFreshnessSpend | undefined,
) {
  /** The candidate charged for `observed`, with the pages agreed so far. */
  const charged = (observed: number, agreed: string[]): DocumentFreshnessCandidateV1 => ({
    ...candidate,
    tokensObserved: candidate.tokensObserved + observed,
    ...(agreed.length === 0 ? {} : { reviewedPages: agreed }),
  });
  const keep = async (observed: number, agreed: string[]) => {
    const kept = { ...charged(observed, agreed), updatedAt: context.now().toISOString() };
    await writeFreshnessCandidate(context.storage.paths.repositoryRoot, kept);
    return kept;
  };
  return {
    charged,
    keep,
    /** The day's tokens first: a death between the two writes only asks this page again. */
    async onAnswer(answer: { tokens: number; observed: number; agreed: string[] }): Promise<void> {
      if (recordSpend === undefined) return;
      await recordSpend(answer.tokens);
      await keep(answer.observed, answer.agreed);
    },
  };
}

/**
 * What ends a review before it asks anything: an answer that could not be kept defers it, and one
 * already recorded for the same bytes settles it. Null when the review has to be asked.
 */
async function outcomeBeforeReview(
  context: FreshnessGenerationContext,
  candidate: DocumentFreshnessCandidateV1,
): Promise<{ candidate: DocumentFreshnessCandidateV1; deferred: string | null } | null> {
  const root = context.storage.paths.repositoryRoot;
  if (
    writerEventSchemaVersion(context.storage.writableEventSchemaVersion) <
    knowledgeMaintenanceEventSchemaVersion
  )
    return { candidate, deferred: "freshness_assessment_reader_transition_required" };
  const settled = await readSettledFreshnessAnswers(root);
  // The review's answer could not be kept beside them, so its call would be spent for nothing.
  if (settled === null) return { candidate, deferred: "freshness_settled_answers_unreadable" };
  const prior = recordedAssessment(settled, candidate);
  if (
    prior === undefined ||
    !(await documentCurrent(context, candidate)) ||
    !(await freshnessDependenciesCurrent(root, prior.assessment.dependency))
  )
    return null;
  const verified = {
    ...candidate,
    state: "verified" as const,
    assessmentReceiptHash: prior.receiptHash,
  };
  await writeFreshnessCandidate(root, verified);
  return { candidate: verified, deferred: null };
}

/** Resume a no-change proposal through a fresh independent provider process, never an apply. */
export async function reviewPendingFreshnessAssessment(
  context: FreshnessGenerationContext,
  candidate: DocumentFreshnessCandidateV1,
  maximumTokens = 30_000,
  /** ADR-0791: the tokens today's budget has left; pages beyond them are reviewed on a later day. */
  tokensAvailable = Number.POSITIVE_INFINITY,
  /** ADR-1025: stores each answered call's tokens, and the review so far on the candidate. */
  recordSpend?: RecordFreshnessSpend,
): Promise<{
  candidate: DocumentFreshnessCandidateV1;
  tokensObserved: number;
  deferred: string | null;
  /**
   * ADR-0604: whether the provider's answer came with its usage; absent when no answer came. A
   * provider that never reports it is paused, whatever its answers said.
   */
  usageReported?: boolean;
}> {
  const root = context.storage.paths.repositoryRoot;
  const before = await outcomeBeforeReview(context, candidate);
  if (before !== null) return { ...before, tokensObserved: 0 };
  const bytes = await context.storage.artifacts.get(
    `lervo-cas://sha256/${candidate.bundleHash.slice(7)}`,
  );
  if (sha256(bytes) !== candidate.bundleHash)
    return { candidate, tokensObserved: 0, deferred: "freshness_evidence_unavailable" };
  const bundle = JSON.parse(
    new TextDecoder("utf8", { fatal: true }).decode(bytes),
  ) as FreshnessEvidenceBundleV1;
  const dependency = candidate.dependencyWitness;
  const generationId = stableId("kfg", [
    candidate.candidateId,
    "independent_assessment",
    DOCUMENT_FRESHNESS_ASSESSMENT_CONTRACT,
  ]);
  // ADR-0754: a no-change asked over pages is reviewed over the same pages, one budget each.
  const pages =
    (candidate.requestPages ?? 1) > 1
      ? (freshnessRequestPages(bundle, freshnessRequestBytesBound(maximumTokens)) ?? [bundle])
      : [bundle];
  const budget = maximumTokens * pages.length;
  const valid =
    dependency !== undefined &&
    bundle.document.hash === candidate.sourceHash &&
    bundle.unresolvedReferences.length === 0 &&
    bundle.coverage?.status === "ready" &&
    !bundle.evidenceTruncated &&
    (await freshnessDependenciesCurrent(root, dependency)) &&
    (await documentCurrent(context, candidate));
  if (!valid || candidate.tokensObserved >= budget) {
    const rejected = await rejectFreshnessCandidate(context, candidate, "rejected", {
      reasonCode: !valid ? "reference_unresolved" : "freshness_budget_exhausted",
      rejectorKind: "deterministic",
      contestedHunkIds: [],
    });
    return { candidate: rejected, tokensObserved: 0, deferred: null };
  }
  const progress = freshnessReviewProgress(context, candidate, recordSpend);
  const reviewed = await reviewOverPages({
    context,
    pages: pages.map(reviewedEvidence),
    generationId,
    spent: candidate.tokensObserved,
    budget,
    maximumTokens,
    ...(candidate.reviewedPages === undefined ? {} : { reviewed: candidate.reviewedPages }),
    tokensAvailable,
    onAnswer: progress.onAnswer,
  });
  if ("carried" in reviewed) {
    const charged = await progress.keep(reviewed.observed, reviewed.agreed);
    return {
      candidate: charged,
      tokensObserved: reviewed.observed,
      deferred: null,
      ...(reviewed.observed > 0 ? { usageReported: true } : {}),
    };
  }
  if ("deferred" in reviewed) {
    // ADR-0587: an abandoned call is charged; pages reviewed before it are charged as observed.
    const charged = progress.charged(reviewed.observed, reviewed.agreed);
    if (reviewed.observed > 0) await writeFreshnessCandidate(root, charged);
    return {
      candidate: charged,
      tokensObserved: reviewed.observed + (reviewed.abandoned ? maximumTokens : 0),
      deferred: reviewed.deferred,
    };
  }
  const { result, answer, observed } = reviewed;
  // A well-formed agreement whose usage is unknown cannot be checked against the budget, so it is
  // unverifiable: the candidate stays, charged, and is asked again. It is never a disagreement.
  const unverifiable = answer !== null && answer.agrees && result.usage === null;
  if (answer === null || unverifiable) {
    const charged = await progress.keep(observed, reviewed.agreed);
    return {
      candidate: charged,
      tokensObserved: observed,
      deferred: unverifiable
        ? "freshness_review_usage_unavailable"
        : result.status === "failed"
          ? "freshness_review_failed"
          : "knowledge_semantic_review_invalid",
      ...(result.status === "generated" ? { usageReported: result.usage !== null } : {}),
    };
  }
  const overBudget = candidate.tokensObserved + observed > budget;
  const agrees = !overBudget && answer!.agrees;
  const current =
    (await freshnessDependenciesCurrent(root, dependency)) &&
    (await documentCurrent(context, candidate));
  let next: DocumentFreshnessCandidateV1;
  if (result.status === "generated" && agrees && current)
    next = await settleFreshnessAssessment({
      context,
      candidate: { ...candidate, tokensObserved: candidate.tokensObserved + observed },
      revision: (await freshnessGit(root, ["rev-parse", "HEAD"])).trim(),
      reviewerIdentity: `${result.provider}/no-capability/${generationId}`,
    });
  else
    next = await rejectReviewedAnswer(
      context,
      { ...candidate, tokensObserved: candidate.tokensObserved + observed },
      answer!,
      current,
    );
  if (next.state === "verified")
    recordFreshnessCandidateOutcome({
      storage: context.storage,
      candidate: next,
      documentHash: next.sourceHash,
      occurredAt: next.updatedAt,
      created: false,
    });
  return {
    candidate: next,
    tokensObserved: observed,
    deferred: null,
    usageReported: result.usage !== null,
  };
}
