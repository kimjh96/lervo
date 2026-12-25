import { canonicalJson, sha256 } from "./integrity.js";
import { supplementalEvidenceUnit, wholeSourceUnit } from "./repository-source-units.js";
import {
  compareScanPaths,
  knowledgeScanPriorityClass,
  scanPriorityClasses,
} from "./scan-priority.js";
import type {
  RepositoryKnowledgeScan,
  RepositoryScanPriorityClass,
  RepositorySource,
  RepositorySourceUnit,
  RepositorySupplementalSource,
} from "./types.js";

export interface ScanRetentionCandidate {
  path: string;
  byteCount: number;
  priority: RepositoryScanPriorityClass;
  /** One validating read. Its text stays in memory only when the budget retains the source. */
  read: () => Promise<RepositorySource | null>;
  supplemental?: RepositorySupplementalSource;
}

export interface ScanRetentionResult {
  sources: RepositorySource[];
  /** Whole-source units of observed-only sources, computed before their text was released. */
  observedUnits: RepositorySourceUnit[];
  coverage: RepositoryKnowledgeScan["coverage"];
  skippedForBudget: RepositoryKnowledgeScan["skippedForBudget"];
  retention: RepositoryKnowledgeScan["retention"];
}

export function observedOnlySource(source: RepositorySource): boolean {
  return source.contentRetention === "observed_only";
}

/** A source whose text the scan holds now or reads where it needs it (ADR-0831). */
function textSource(
  source: RepositorySource,
): source is RepositorySource & { contentHash: string } {
  return (
    source.status === "included" &&
    source.contentHash !== null &&
    (source.content !== undefined || source.contentRetention === "deferred")
  );
}

/**
 * ADR-0544: every eligible source is read and hashed; `maxTotalBytes` bounds only the text kept in
 * memory, spent in retention order with code-point path order inside each class. Coverage is
 * complete when no knowledge-class source (classes 1–4) had to be released.
 */
export async function admitRetainedContent(input: {
  projectId: string;
  maxTotalBytes: number;
  candidates: readonly ScanRetentionCandidate[];
  /** Reads a deferred source's text, checked against its hash, when the budget releases it. */
  readText: (source: RepositorySource) => Promise<string>;
}): Promise<ScanRetentionResult> {
  const ordered = [...input.candidates].sort(
    (left, right) =>
      scanPriorityClasses.indexOf(left.priority) - scanPriorityClasses.indexOf(right.priority) ||
      compareScanPaths(left.path, right.path),
  );
  const sources: RepositorySource[] = [];
  const observedUnits: RepositorySourceUnit[] = [];
  const observedClasses = new Set<RepositoryScanPriorityClass>();
  let retainedBytes = 0;
  let observedCount = 0;
  let observedBytes = 0;
  for (const candidate of ordered) {
    const retain = retainedBytes + candidate.byteCount <= input.maxTotalBytes;
    const source = await candidate.read();
    if (source === null) continue;
    // An opaque resource keeps no text, so it neither spends the retained-content budget nor
    // becomes observed-only. A deferred source spends it as if its text were held.
    if (!textSource(source) || retain) {
      sources.push(source);
      if (textSource(source)) retainedBytes += source.byteCount;
      continue;
    }
    const { content: held, contentRetention: _retention, ...metadata } = source;
    const readable = {
      ...metadata,
      content: held ?? (await input.readText(source)),
      contentHash: source.contentHash,
    };
    observedUnits.push(
      candidate.supplemental === undefined
        ? wholeSourceUnit(input.projectId, readable)
        : supplementalEvidenceUnit(input.projectId, readable, candidate.supplemental),
    );
    sources.push({ ...metadata, contentRetention: "observed_only" });
    observedCount += 1;
    observedBytes += source.byteCount;
    observedClasses.add(candidate.priority);
  }
  const classes = scanPriorityClasses.filter((value) => observedClasses.has(value));
  return {
    sources,
    observedUnits,
    coverage: classes.some(knowledgeScanPriorityClass) ? "partial" : "complete",
    skippedForBudget: { count: observedCount, bytes: observedBytes, classes: [...classes] },
    retention: { observedOnly: { count: observedCount, bytes: observedBytes, classes } },
  };
}

/**
 * Binds projections whose value depends on extracted units to the set of sources whose text was
 * not retained, so observed-only and fully retained scans never share an entry.
 */
export function scanRetentionDigest(scan: Pick<RepositoryKnowledgeScan, "sources">): string {
  return sha256(
    canonicalJson(
      scan.sources
        .filter(observedOnlySource)
        .map((source) => source.path)
        .sort(compareScanPaths),
    ),
  );
}
