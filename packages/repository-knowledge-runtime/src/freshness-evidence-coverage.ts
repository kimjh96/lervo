// Whether the evidence of a question covers all that the question is about, and what is missing.
import {
  freshnessEvidenceFileAllowed,
  type DocumentFreshnessEvidenceItem,
  type DocumentFreshnessFindingV1,
} from "@lervo/repository-knowledge";

import type { expandFreshnessPathChanges } from "./freshness-directory-evidence.js";
import type { FreshnessEvidenceBundleV1 } from "./freshness-evidence-bundle.js";
import type { FreshnessEvidenceGap } from "./freshness-evidence-gap.js";

/** The changed paths, each where it stands now, that `evidence` says nothing of. */
export function pathsWithoutEvidence(
  changes: DocumentFreshnessFindingV1["connectedPathChanges"],
  evidence: Iterable<DocumentFreshnessEvidenceItem>,
): string[] {
  const covered = new Set([...evidence].map(({ path }) => path));
  return changes
    .map((change) => change.renamedTo ?? change.path)
    .filter((path) => !covered.has(path));
}

/** Whether every changed path, removed name, and listed directory entry kept an evidence item. */
export function bundleCoverage(
  documentPath: string,
  expanded: Awaited<ReturnType<typeof expandFreshnessPathChanges>>,
  items: readonly DocumentFreshnessEvidenceItem[],
  { paths, names }: NonNullable<FreshnessEvidenceBundleV1["withoutEvidence"]>,
): FreshnessEvidenceBundleV1["coverage"] {
  const gaps: FreshnessEvidenceGap[] = [
    ...(freshnessEvidenceFileAllowed(documentPath)
      ? []
      : [{ reason: "document_not_readable" as const, path: documentPath }]),
    ...expanded.gaps,
  ];
  return {
    status:
      gaps.length > 0
        ? "unavailable"
        : items.length === 0 ||
            paths.length + names.length > 0 ||
            expanded.directories.some((directory) => directory.omitted > 0)
          ? "incomplete"
          : "ready",
    selectedCount: items.length,
    omittedCount: expanded.directories.reduce((sum, directory) => sum + directory.omitted, 0),
    nextCursor:
      expanded.directories.find((directory) => directory.nextCursor !== null)?.nextCursor ?? null,
    ...(gaps.length === 0 ? {} : { gaps }),
  };
}
