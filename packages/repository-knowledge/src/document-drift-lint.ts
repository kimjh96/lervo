import type { DecisionTaxonomy } from "@lervo/project";

import {
  lintDocumentReferences,
  currentMarkdownDocuments,
  MAXIMUM_REFERENCE_FINDINGS_PER_CODE,
  ignoredReferenceTargets,
  repositoryPathOracle,
  type RepositoryPathOracle,
} from "./document-reference-lint.js";
import { documentFreshnessAssessmentStatePath } from "./document-freshness-assessment-store.js";
import type { DocumentStalenessReport } from "./document-staleness-evaluation.js";
import {
  observeRepositoryDocumentStaleness,
  type DocumentStalenessObservationMode,
} from "./document-staleness-state.js";
import { withProcessCostScope } from "./process-cost-observation.js";
import type { DocumentTextFactsReader } from "./document-text-facts.js";
import { documentFreshnessRecord } from "./document-freshness-kind.js";
import { documentFreshnessPolicy } from "./document-freshness-policy.js";
import { canonicalJson, sha256 } from "./integrity.js";
import type { JudgedStalenessGit } from "./kept-staleness-judgments.js";
import { lintUnconnectedDocuments, type LintRelationWeb } from "./document-unconnected-lint.js";
import { scanRetentionDigest } from "./scan-retention.js";
import type {
  KnowledgeLintIssue,
  KnowledgeLintResult,
  RepositoryKnowledgePolicy,
  RepositoryKnowledgeScan,
  RepositorySourceUnitIdentity,
  UnstoredPreparationCache,
} from "./types.js";

export type DocumentStalenessLintMode = DocumentStalenessObservationMode | "skip";

/** The lint could not read which documents a review settled. */
export const DOCUMENT_ANSWERS_UNREAD = "document_settled_answers_unreadable";

const MAXIMUM_LISTED_CHANGED_PATHS = 5;

function staleIssue(finding: DocumentStalenessReport["stale"][number]): KnowledgeLintIssue {
  const listed = finding.changedPaths.slice(0, MAXIMUM_LISTED_CHANGED_PATHS);
  const more = finding.changedPaths.length - listed.length;
  const changed =
    listed.length === 0
      ? ""
      : ` Changed connected paths: ${listed.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`;
  return {
    code: "document_stale",
    severity: "warning",
    path: finding.path,
    ...(listed[0] === undefined ? {} : { target: listed[0] }),
    reasons: finding.reasons,
    message: `The document is stale against its verified revision ${finding.verifiedRevision?.slice(0, 12) ?? "unknown"} (${finding.reasons.join(", ")}).${changed}`,
  };
}

/**
 * Staleness findings for living documents. ADR-0716: a record is never notified for staleness;
 * its link findings stay, because they come from the reference lint.
 */
export function documentStalenessLintIssues(
  report: DocumentStalenessReport,
  record: (path: string) => boolean = () => false,
): KnowledgeLintIssue[] {
  if (report.status !== "observed") return [];
  const stale = report.stale.filter((finding) => !record(finding.path));
  const unknown = report.unknown.filter((finding) => !record(finding.path));
  const issues = stale.slice(0, MAXIMUM_REFERENCE_FINDINGS_PER_CODE).map(staleIssue);
  // Findings past the report's bound were never listed, so they cannot be told apart from records.
  const omitted = stale.length + report.truncated.stale - issues.length;
  if (omitted > 0)
    issues.push({
      code: "document_reference_findings_truncated",
      severity: "warning",
      path: ".",
      reasons: ["document_stale"],
      message: `${omitted} additional document_stale findings were omitted from this bounded report.`,
    });
  const unknownCount = unknown.length + report.truncated.unknown;
  if (unknownCount > 0)
    issues.push({
      code: "document_staleness_unknown",
      severity: "warning",
      path: ".",
      reasons: [...new Set(unknown.flatMap((finding) => finding.reasons))].sort(),
      message: `${unknownCount} documents with connected paths have unknown staleness; unknown is not current.`,
    });
  return issues;
}

/** Says that the staleness findings of this lint were judged without the settled answers. */
function answersUnreadIssue(reason: string): KnowledgeLintIssue {
  return {
    code: DOCUMENT_ANSWERS_UNREAD,
    severity: "warning",
    path: documentFreshnessAssessmentStatePath,
    reasons: [reason],
    message: `The reviews that settled documents could not be read (${reason}), so a document one of them settles may be named stale here.`,
  };
}

/**
 * Names what decides which references connect a document: everything `ignoredReferenceTargets` and
 * the oracle's `topLevel` answer from.
 */
function connectionsDigest(
  { policy, generatedPaths }: Parameters<typeof ignoredReferenceTargets>[0],
  { topLevelNames }: Pick<RepositoryPathOracle, "topLevelNames">,
): string {
  const { publicationRoot, exclude } = policy;
  return sha256(
    canonicalJson({
      publicationRoot,
      exclude,
      generatedPaths: [...generatedPaths].sort(),
      topLevel: [...topLevelNames].sort(),
    }),
  );
}

/**
 * Document drift findings for `lervo knowledge lint`: references, role targets, unconnected
 * living documents, and staleness.
 */
export async function lintDocumentDrift(input: {
  root: string;
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  policy: RepositoryKnowledgePolicy;
  generatedPaths: ReadonlySet<string>;
  taxonomy: DecisionTaxonomy | null;
  normalizationRecords: ReadonlyArray<{ path: string; outputPaths: readonly string[] }>;
  staleness: DocumentStalenessLintMode;
  stalenessGit: JudgedStalenessGit;
  now?: Date;
  factsOf: DocumentTextFactsReader;
  relationWeb: LintRelationWeb;
}): Promise<{
  issues: KnowledgeLintIssue[];
  documentStaleness: KnowledgeLintResult["documentStaleness"];
  unstoredPreparationCaches: UnstoredPreparationCache[];
}> {
  const documents = currentMarkdownDocuments(input.scan, input.taxonomy, input.factsOf);
  const oracle = repositoryPathOracle(input.root, input.scan);
  const issues = await withProcessCostScope("references", () =>
    lintDocumentReferences({ ...input, documents, oracle }),
  );
  const { staleness: mode } = input;
  if (mode === "skip")
    return { issues, documentStaleness: undefined, unstoredPreparationCaches: [] };
  // ADR-0716: one aggregate finding, skipped with staleness for transaction-bound checks.
  const now = input.now ?? new Date();
  const unconnected = await withProcessCostScope("connections", () =>
    lintUnconnectedDocuments({ ...input, now }),
  );
  issues.push(...unconnected.issues);
  const { recordRoots } = documentFreshnessPolicy(input.policy);
  const record = (path: string) => documentFreshnessRecord(path, recordRoots);
  const { report, answersUnread } = await withProcessCostScope("staleness", () =>
    observeRepositoryDocumentStaleness({
      root: input.root,
      coverage: input.scan.coverage,
      retentionDigest: scanRetentionDigest(input.scan),
      mode,
      documents: documents.map(({ source, facts }) => ({ path: source.path, facts })),
      normalizationRecords: input.normalizationRecords,
      ignored: ignoredReferenceTargets(input),
      topLevel: oracle.topLevel,
      connections: connectionsDigest(input, oracle),
      git: input.stalenessGit,
      now,
    }),
  );
  const { stale: verificationDue, ...counts } = report.counts;
  return {
    issues: [
      ...issues,
      ...(answersUnread === null ? [] : [answersUnreadIssue(answersUnread)]),
      ...documentStalenessLintIssues(report, record),
    ],
    unstoredPreparationCaches: unconnected.unstored,
    documentStaleness: {
      coverage: report.coverage,
      status: report.status,
      currentRevision: report.currentRevision,
      nextReviewDueAt: report.nextReviewDueAt ?? null,
      ...counts,
      verificationDue,
    },
  };
}
