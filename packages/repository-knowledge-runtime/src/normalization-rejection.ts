import { inOneOrder } from "@lervo/name-order-contract";
import type {
  DocumentNormalizationAnswerRefusedError,
  DocumentNormalizationCandidate,
  DocumentNormalizationReviewFeedback,
  KnowledgeConvergenceInput,
} from "@lervo/repository-knowledge";

import { answerRefusal, storedAnswerRefusal, type AnswerRefusal } from "./answer-refusal.js";
import {
  boundedReviewReasons,
  MAXIMUM_SOURCE_GENERATION_ATTEMPTS,
  mergeParkedSources,
  parkedPaths,
  type ParkedConvergenceSource,
} from "./convergence-parking.js";
import type { NormalizationSemanticDecision } from "./normalization-review.js";
import {
  refusedByEarlierLogic,
  storedVerificationRefusal,
  verificationRefusal,
  type VerificationRefusal,
} from "./verification-refusal.js";

/** A pre-ADR-0479 rejection kept only its hash; regeneration then says only that it was rejected. */
const UNRETAINED_REASON =
  "An independent reviewer rejected the previous rewrite of this exact source; its reasons were not retained.";

interface RejectedGenerations {
  attempts: number;
  reasons: string[];
}

/**
 * One document's rejected generations for one exact content hash. `attempts` and `reasons` hold
 * what a reviewer or the link check rejected. `verification` holds what the repository's own
 * verification refused, and lasts only as long as the logic that applied those rewrites (ADR-0920).
 * `answer` holds what Lervo's answer contract refused, and lasts only as long as that contract
 * (ADR-0952).
 */
export interface NormalizationRejection extends RejectedGenerations {
  contentHash: string;
  verification?: RejectedGenerations & VerificationRefusal;
  answer?: RejectedGenerations & AnswerRefusal;
}

type CandidateItem = DocumentNormalizationCandidate["items"][number];
type RejectedItem = Pick<CandidateItem, "sourcePath" | "sourceContentHash">;

function reviewReasons(decision: NormalizationSemanticDecision): string[] {
  if (decision.reasons !== undefined) return boundedReviewReasons(decision.reasons);
  const failed = Object.entries(decision.checks)
    .filter(([, passed]) => !passed)
    .map(([check]) => check);
  return boundedReviewReasons([
    failed.length
      ? `${decision.rationale} (failed checks: ${failed.join(", ")})`
      : decision.rationale,
  ]);
}

function rejectedGenerations(
  value: Partial<RejectedGenerations> | null | undefined,
): RejectedGenerations | null {
  return Number.isSafeInteger(value?.attempts) && Array.isArray(value?.reasons)
    ? {
        attempts: value.attempts!,
        reasons: boundedReviewReasons(value.reasons.filter((item) => typeof item === "string")),
      }
    : null;
}

/** A stored record as the current logic counts it, or null when nothing of it still counts. */
function countedRejection(
  record: Partial<NormalizationRejection> | null,
): NormalizationRejection | null {
  const reviewed = rejectedGenerations(record);
  if (typeof record?.contentHash !== "string" || reviewed === null) return null;
  const verification = countedRefusal(record.verification, storedVerificationRefusal);
  const answer = countedRefusal(record.answer, storedAnswerRefusal);
  const refused = record.verification !== undefined || record.answer !== undefined;
  if (refused && verification === null && answer === null && reviewed.attempts === 0) return null;
  return {
    contentHash: record.contentHash,
    ...reviewed,
    ...(verification === null ? {} : { verification }),
    ...(answer === null ? {} : { answer }),
  };
}

/** Stored refusals that name the logic that made them, or null unless the current logic did. */
function countedRefusal<Refusal extends { evaluationContract: string }>(
  value: Partial<RejectedGenerations> | undefined,
  stored: (value: unknown) => Refusal | null,
): (RejectedGenerations & Refusal) | null {
  const refused = rejectedGenerations(value);
  const refusal = stored(value);
  return refused === null || refusal === null || refusedByEarlierLogic(refusal)
    ? null
    : { ...refused, ...refusal };
}

/**
 * ADR-0479 records keyed by source path. A pre-ADR record held only the rejected hash; it counts as
 * one attempt whose reasons are recovered from the obligation's last review when they still match.
 */
export function normalizationRejections(
  state: KnowledgeConvergenceInput,
): Map<string, NormalizationRejection> {
  const records = new Map<string, NormalizationRejection>();
  const current = state.stageData.normalizationRejections as
    Record<string, Partial<NormalizationRejection>> | undefined;
  for (const [path, stored] of Object.entries(current ?? {})) {
    const record = countedRejection(stored);
    if (record !== null) records.set(path, record);
  }
  const legacy = state.stageData.normalizationRejected as Record<string, unknown> | undefined;
  const review = state.stageData.normalizationReview as
    { decisions?: NormalizationSemanticDecision[] } | null | undefined;
  for (const [path, contentHash] of Object.entries(legacy ?? {})) {
    if (records.has(path) || typeof contentHash !== "string") continue;
    const decision = review?.decisions?.find(
      (item) => item.decision === "reject" && item.sourceContentHash === contentHash,
    );
    records.set(path, {
      contentHash,
      attempts: 1,
      reasons: decision === undefined ? [] : reviewReasons(decision),
    });
  }
  return records;
}

/** The rejections of `state` that still bind the given bytes, for the obligation that follows it. */
export function boundNormalizationRejections(
  state: KnowledgeConvergenceInput,
  sources: readonly { path: string; contentHash: string }[],
): Record<string, NormalizationRejection> {
  const hashes = new Map(sources.map(({ path, contentHash }) => [path, contentHash]));
  return Object.fromEntries(
    [...normalizationRejections(state)].filter(
      ([path, { contentHash }]) => hashes.get(path) === contentHash,
    ),
  );
}

/** Rewrites the record of each item, starting from an empty one when its bytes were not rejected. */
function rejectItems<Item extends RejectedItem>(
  previous: ReadonlyMap<string, NormalizationRejection>,
  items: readonly Item[],
  reject: (prior: NormalizationRejection, item: Item) => NormalizationRejection,
): Record<string, NormalizationRejection> {
  const records = new Map(previous);
  for (const item of items) {
    const prior = records.get(item.sourcePath);
    records.set(
      item.sourcePath,
      reject(
        prior?.contentHash === item.sourceContentHash
          ? prior
          : { contentHash: item.sourceContentHash, attempts: 0, reasons: [] },
        item,
      ),
    );
  }
  return Object.fromEntries([...records].sort(([left], [right]) => inOneOrder(left, right)));
}

/** Adds one rejected generation per rejected candidate item, with the reviewer's bounded reasons. */
export function recordNormalizationRejections(
  previous: Map<string, NormalizationRejection>,
  candidate: DocumentNormalizationCandidate,
  decisions: readonly NormalizationSemanticDecision[],
): Record<string, NormalizationRejection> {
  const rejected = new Map<CandidateItem, NormalizationSemanticDecision>();
  for (const decision of decisions)
    if (decision.decision === "reject")
      rejected.set(
        candidate.items.find((entry) => entry.operationId === decision.operationId)!,
        decision,
      );
  return rejectItems(previous, [...rejected.keys()], (prior, item) => ({
    ...prior,
    attempts: prior.attempts + 1,
    reasons: reviewReasons(rejected.get(item)!),
  }));
}

/**
 * Rejects each candidate item whose written documents broke a Markdown link (core-loop host defect
 * 4). It counts as one rejected generation, like a review rejection, so the document regenerates
 * with the reason until its bounded attempts run out and is then parked.
 */
export function recordNormalizationLinkRejections(
  previous: Map<string, NormalizationRejection>,
  candidate: DocumentNormalizationCandidate,
  links: ReadonlyArray<{ path: string; target: string }>,
): Record<string, NormalizationRejection> {
  const writes = (item: CandidateItem) =>
    new Set([item.sourcePath, ...item.outputs.map((output) => output.path)]);
  const blamed = candidate.items.filter((item) =>
    links.some((link) => writes(item).has(link.path)),
  );
  return rejectItems(previous, blamed.length ? blamed : candidate.items, (prior, item) => {
    const own = links.filter((link) => writes(item).has(link.path)).map((link) => link.target);
    const reason = `The rewrite broke Markdown links that the original did not: ${(own.length ? own : links.map((link) => link.target)).slice(0, 10).join(", ")}. Keep every link target an existing repository path.`;
    return { ...prior, attempts: prior.attempts + 1, reasons: boundedReviewReasons([reason]) };
  });
}

/**
 * Rejects every candidate item of a batch the repository's own verification refused. The suite
 * judges the batch as a whole, so no single document is blamed: each counts one refused
 * generation and regenerates alone, where the next verification judges it by itself. The count is
 * kept apart from review rejections, because how Lervo applied the batch can be the cause.
 */
export function recordNormalizationVerificationRejections(
  previous: Map<string, NormalizationRejection>,
  candidate: DocumentNormalizationCandidate,
  failure: { suiteId: string; commandId: string; exitCode: number | null } | null,
): Record<string, NormalizationRejection> {
  const command =
    failure === null
      ? "The repository's verification"
      : `The repository's verification suite ${failure.suiteId} failed at command ${failure.commandId}${failure.exitCode === null ? "" : ` (exit code ${failure.exitCode})`}. It`;
  const reasons = boundedReviewReasons([
    `${command} failed with this batch of ${candidate.items.length} rewritten document(s) applied and passed without it.`,
  ]);
  return rejectItems(previous, candidate.items, (prior) => ({
    ...prior,
    verification: {
      attempts: (prior.verification?.attempts ?? 0) + 1,
      reasons,
      ...verificationRefusal(failure),
    },
  }));
}

/** Counts one refused generation against the document whose answer Lervo's contract refused. */
export function recordNormalizationAnswerRefusal(
  previous: Map<string, NormalizationRejection>,
  refused: DocumentNormalizationAnswerRefusedError,
): Record<string, NormalizationRejection> {
  return rejectItems(previous, [refused], (prior) => ({
    ...prior,
    answer: {
      attempts: (prior.answer?.attempts ?? 0) + 1,
      reasons: boundedReviewReasons([refused.message]),
      ...answerRefusal(),
    },
  }));
}

export type NormalizationAdmission =
  | { kind: "fresh" }
  | { kind: "regenerate"; feedback: DocumentNormalizationReviewFeedback }
  | { kind: "exhausted"; parked: ParkedConvergenceSource };

/** Every generation of these bytes that was rejected or refused, whoever refused it. */
function rejectedGenerationCount({ attempts, verification, answer }: NormalizationRejection) {
  return attempts + (verification?.attempts ?? 0) + (answer?.attempts ?? 0);
}

/** Whether the generation under review is the last one the document may have at these bytes. */
export function lastNormalizationGeneration(
  rejection: NormalizationRejection | undefined,
  contentHash: string,
): boolean {
  const rejected = rejection?.contentHash === contentHash ? rejectedGenerationCount(rejection) : 0;
  return rejected + 1 >= MAXIMUM_SOURCE_GENERATION_ATTEMPTS;
}

/** A rejected document regenerates with the reasons until its bounded attempts are exhausted. */
export function normalizationAdmission(
  path: string,
  contentHash: string | undefined,
  rejection: NormalizationRejection | undefined,
): NormalizationAdmission {
  if (rejection === undefined || rejection.contentHash !== contentHash) return { kind: "fresh" };
  const { verification, answer } = rejection;
  const attempts = rejectedGenerationCount(rejection);
  const reasons = boundedReviewReasons([
    ...rejection.reasons,
    ...(verification?.reasons ?? []),
    ...(answer?.reasons ?? []),
  ]);
  if (attempts < MAXIMUM_SOURCE_GENERATION_ATTEMPTS)
    return {
      kind: "regenerate",
      feedback: {
        attempt: attempts + 1,
        reasons: reasons.length ? reasons : [UNRETAINED_REASON],
      },
    };
  return {
    kind: "exhausted",
    parked: {
      stage: "normalization",
      path,
      contentHash: rejection.contentHash,
      attempts,
      reasons,
      ...parkedCause(rejection),
    },
  };
}

/** What parks an exhausted document: a refusal the next logic judges anew comes before a review. */
function parkedCause({
  verification,
  answer,
}: NormalizationRejection): Pick<ParkedConvergenceSource, "reason" | "verification" | "answer"> {
  if (verification !== undefined)
    return {
      reason: "verification_failed",
      verification: {
        evaluationContract: verification.evaluationContract,
        failedCommand: verification.failedCommand,
      },
    };
  if (answer !== undefined)
    return { reason: "answer_refused", answer: { evaluationContract: answer.evaluationContract } };
  return { reason: "review_rejected" };
}

/** Partitions pending documents into fresh, regenerating, and parked ones for the exact bytes. */
export function admitNormalizationDocuments(
  pending: readonly string[],
  sources: ReadonlyMap<string, string>,
  rejections: ReadonlyMap<string, NormalizationRejection>,
  parked: readonly ParkedConvergenceSource[],
) {
  const already = parkedPaths(parked, "normalization", (path) => sources.get(path));
  const fresh: string[] = [];
  const regenerate = new Map<string, DocumentNormalizationReviewFeedback>();
  const exhausted: ParkedConvergenceSource[] = [];
  for (const path of pending) {
    if (already.has(path)) continue;
    const decision = normalizationAdmission(path, sources.get(path), rejections.get(path));
    if (decision.kind === "fresh") fresh.push(path);
    else if (decision.kind === "regenerate") regenerate.set(path, decision.feedback);
    else exhausted.push(decision.parked);
  }
  // A parked document that changed bytes or stopped being pending is no longer parked.
  const pendingPaths = new Set(pending);
  return {
    fresh,
    regenerate,
    parked: mergeParkedSources(
      parked.filter(
        (item) =>
          item.stage !== "normalization" || (already.has(item.path) && pendingPaths.has(item.path)),
      ),
      exhausted,
    ),
  };
}
