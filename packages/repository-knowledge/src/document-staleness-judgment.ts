// What decides whether one document is stale: what it is connected to, and what the commit that
// last verified it and HEAD hold at those paths. The report over every document is made elsewhere.
import {
  evaluateDocumentStaleness,
  type DocumentStalenessRepositorySnapshot,
} from "@lervo/documents";
import type { DocumentManifest } from "@lervo/schemas";

import {
  documentFreshnessAssessmentEndsAt,
  documentFreshnessAssessmentMatches,
  type DocumentFreshnessAssessmentV1,
} from "./document-freshness-assessment.js";
import type { GitPathRevision } from "./document-staleness-git.js";
import type { DocumentTextFacts } from "./document-text-facts.js";
import { sha256, stableId } from "./integrity.js";
import { compareScanPaths } from "./scan-priority.js";

/** Review interval for inferred manifests; code drift, not age, is the primary signal. */
export const INFERRED_REVIEW_INTERVAL_DAYS = 365;
export const MAXIMUM_CONNECTED_PATHS = 32;
const INCONSISTENT_EVIDENCE = "staleness_evidence_inconsistent";

export type DocumentStalenessStatus = "current" | "stale" | "unknown";

export interface DocumentStalenessFinding {
  path: string;
  status: DocumentStalenessStatus;
  verifiedRevision: string | null;
  /** Evaluator reason names, or `connected_paths_not_inferred` / `document_history_unavailable`. */
  reasons: string[];
  connectedPaths: string[];
  changedPaths: string[];
}

/** What one document came to; `reviewDueAt` is when time alone changes that. */
export type StalenessJudgment =
  | { status: "current"; reviewDueAt: string }
  /** Nothing to compare: no committed version, or no connected path that a commit held. */
  | { status: "unevaluated"; reviewDueAt: null }
  | { status: "stale" | "unknown"; reviewDueAt: string | null; finding: DocumentStalenessFinding };

/** What decides a judgment beside the document's own path and text. */
export interface StalenessJudgmentScope {
  head: string;
  /** Names which references connect a document: what is ignored, and what the root holds. */
  connections: string;
  /** Names which normalization records verify which documents. */
  normalization: string;
}

/** A document with the revision that verified it and the paths it may be connected to. */
export interface StalenessQuestion {
  path: string;
  textHash: string;
  verified: GitPathRevision | null;
  candidates: string[];
}

/**
 * Deterministic connected-path candidates: references other than Markdown documents, the document
 * itself, its ancestor directories, ignored or generated paths, and weak paths whose first segment
 * is absent at the repository root; sorted and bounded.
 */
export function inferConnectedPathCandidates(input: {
  path: string;
  references: DocumentTextFacts["references"];
  ignored: (target: string) => boolean;
  topLevel: (segment: string) => boolean;
}): string[] {
  const candidates = new Set<string>();
  for (const reference of input.references) {
    const target = reference.target;
    // A directory containing the document would connect it to its own siblings.
    if (
      target === input.path ||
      input.path.startsWith(`${target}/`) ||
      /\.mdx?$/iu.test(target) ||
      input.ignored(target) ||
      (reference.weak === true && !input.topLevel(target.split("/")[0]!))
    )
      continue;
    candidates.add(target);
  }
  return [...candidates].sort(compareScanPaths).slice(0, MAXIMUM_CONNECTED_PATHS);
}

function inferredManifest(input: {
  path: string;
  connectedPaths: string[];
  verifiedRevision: string;
  verifiedAt: string;
}): DocumentManifest {
  return {
    schemaVersion: 1,
    documentId: stableId("doc", { path: input.path }),
    record: {
      path: input.path,
      kind: "canonical",
      responsibleParty: { kind: "team", id: "repository" },
      connectedPaths: input.connectedPaths,
      verifiedRevision: input.verifiedRevision,
      verifiedAt: input.verifiedAt,
      reviewIntervalDays: INFERRED_REVIEW_INTERVAL_DAYS,
      ownership: { mode: "user" },
    },
    contentPolicy: {
      mode: "user_managed",
      mediaType: "text/markdown; charset=utf-8",
      profileId: "lervo.inferred-staleness/v1",
      locale: "en",
      audience: "mixed",
      metadataPlacement: "sidecar",
      historyMode: "separate_documents",
      splitStrategy: "topic_documents",
      automaticWrites: false,
      splitRecommendedAtBytes: 32768,
      oversizeReviewAtBytes: 65536,
      overflowAction: "report_split_recommended",
    },
    relations: { supersedesDocumentIds: [], relatedDocumentIds: [] },
  };
}

function snapshot(
  revision: string,
  paths: readonly string[],
  objects: ReadonlyMap<string, string | null>,
): DocumentStalenessRepositorySnapshot {
  const files: Record<string, string> = {};
  for (const path of paths) {
    const object = objects.get(`${revision}:${path}`);
    if (object !== null && object !== undefined) files[path] = sha256(object);
  }
  return { revision, files };
}

/** A review that found a document right as it stands, and the policy that lets it answer. */
export interface StalenessReview {
  assessment: DocumentFreshnessAssessmentV1;
  policyHash: string;
}

interface JudgedDocument {
  question: StalenessQuestion;
  head: string;
  objects: ReadonlyMap<string, string | null>;
  now: Date;
}

/** Whether the review answered every reason, and nothing it read has moved since. */
function answeredByReview(
  { question, head, objects, now }: JudgedDocument,
  { reasons, connectedPaths }: Pick<DocumentStalenessFinding, "reasons" | "connectedPaths">,
  { assessment, policyHash }: StalenessReview,
): boolean {
  return (
    reasons.every(
      (reason) => reason === "connected_path_changed" || reason === "review_interval_elapsed",
    ) &&
    documentFreshnessAssessmentMatches({
      assessment,
      documentHash: question.textHash,
      policyHash,
      connectedPaths,
      objects,
      revision: head,
      now,
    })
  );
}

/**
 * Judges one document against the snapshot at its verified revision. `objects` holds what `head`
 * and that revision have at the document's path and at each of its candidates.
 */
export function judgeDocumentStaleness(
  input: JudgedDocument & { review?: StalenessReview },
): StalenessJudgment {
  const { head, objects, now } = input;
  const { path, verified, candidates } = input.question;
  if (verified === null) return { status: "unevaluated", reviewDueAt: null };
  const heldAt = (revision: string, candidate: string): boolean =>
    (objects.get(`${revision}:${candidate}`) ?? null) !== null;
  const connectedPaths = candidates.filter(
    (candidate) => heldAt(head, candidate) || heldAt(verified.revision, candidate),
  );
  if (connectedPaths.length === 0) return { status: "unevaluated", reviewDueAt: null };
  const paths = [path, ...connectedPaths];
  const finding = { path, verifiedRevision: verified.revision, connectedPaths };
  try {
    const verifiedAt = new Date(verified.committedAt);
    const evaluatedAt = now < verifiedAt ? verifiedAt : now;
    const result = evaluateDocumentStaleness({
      manifest: inferredManifest({
        path,
        connectedPaths,
        verifiedRevision: verified.revision,
        verifiedAt: verifiedAt.toISOString(),
      }),
      evaluatedAt: evaluatedAt.toISOString(),
      currentSnapshot: snapshot(head, paths, objects),
      ...(verified.revision === head
        ? {}
        : { verifiedSnapshot: snapshot(verified.revision, paths, objects) }),
    });
    const reviewDueAt = result.signals.reviewInterval.dueAt;
    const { review } = input;
    if (result.status === "current") return { status: "current", reviewDueAt };
    if (
      review !== undefined &&
      answeredByReview(input, { reasons: result.reasons, connectedPaths }, review)
    )
      return {
        status: "current",
        reviewDueAt: documentFreshnessAssessmentEndsAt(review.assessment).toISOString(),
      };
    return {
      status: result.status,
      reviewDueAt,
      finding: {
        ...finding,
        status: result.status,
        reasons: [...result.reasons],
        changedPaths: [...result.signals.connectedPaths.changedPaths],
      },
    };
  } catch {
    return {
      status: "unknown",
      reviewDueAt: null,
      finding: {
        ...finding,
        status: "unknown",
        reasons: [INCONSISTENT_EVIDENCE],
        changedPaths: [],
      },
    };
  }
}

/** Whether a judgment follows from what was read, and not from evidence that could not be judged. */
export function settledJudgment(judgment: StalenessJudgment): boolean {
  return !("finding" in judgment && judgment.finding.reasons.includes(INCONSISTENT_EVIDENCE));
}
