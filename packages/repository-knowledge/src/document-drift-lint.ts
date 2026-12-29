import type { DecisionTaxonomy } from "@lervo/project";

import { documentReferenceReader, type DocumentDerivations } from "./document-derivations.js";
import {
  lintDocumentReferences,
  currentMarkdownDocumentSources,
  MAXIMUM_REFERENCE_FINDINGS_PER_CODE,
  ignoredReferenceTargets,
  repositoryPathOracle,
} from "./document-reference-lint.js";
import type { DocumentStalenessReport } from "./document-staleness-evaluation.js";
import type { DocumentStalenessGitPort } from "./document-staleness-git.js";
import {
  observeRepositoryDocumentStaleness,
  type DocumentStalenessObservationMode,
} from "./document-staleness-state.js";
import { documentFreshnessRecord } from "./document-freshness-kind.js";
import { documentFreshnessPolicy } from "./document-freshness-policy.js";
import { lintUnconnectedDocuments } from "./document-unconnected-lint.js";
import { scanRetentionDigest } from "./scan-retention.js";
import type {
  KnowledgeLintIssue,
  KnowledgeLintResult,
  RepositoryKnowledgePolicy,
  RepositoryKnowledgeScan,
  RepositorySourceUnitIdentity,
} from "./types.js";

export type DocumentStalenessLintMode = DocumentStalenessObservationMode | "skip";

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
  stalenessGit: DocumentStalenessGitPort;
  now?: Date;
  derivations?: DocumentDerivations | undefined;
}): Promise<{
  issues: KnowledgeLintIssue[];
  documentStaleness: KnowledgeLintResult["documentStaleness"];
}> {
  const referencesOf = documentReferenceReader(input.derivations);
  const issues = await lintDocumentReferences({ ...input, referencesOf });
  if (input.staleness === "skip") return { issues, documentStaleness: undefined };
  // ADR-0716: one aggregate finding, skipped with staleness for transaction-bound checks.
  issues.push(...(await lintUnconnectedDocuments({ root: input.root, policy: input.policy })));
  const { recordRoots } = documentFreshnessPolicy(input.policy);
  const record = (path: string) => documentFreshnessRecord(path, recordRoots);
  const oracle = repositoryPathOracle(input.root, input.scan);
  const report = await observeRepositoryDocumentStaleness({
    root: input.root,
    coverage: input.scan.coverage,
    retentionDigest: scanRetentionDigest(input.scan),
    mode: input.staleness,
    documents: currentMarkdownDocumentSources(input.scan, input.taxonomy).map((source) => ({
      path: source.path,
      content: source.content!,
    })),
    normalizationRecords: input.normalizationRecords,
    ignored: ignoredReferenceTargets(input),
    topLevel: oracle.topLevel,
    git: input.stalenessGit,
    now: input.now ?? new Date(),
    referencesOf,
  });
  const { stale: verificationDue, ...counts } = report.counts;
  return {
    issues: [...issues, ...documentStalenessLintIssues(report, record)],
    documentStaleness: {
      coverage: report.coverage,
      status: report.status,
      currentRevision: report.currentRevision,
      ...counts,
      verificationDue,
    },
  };
}
