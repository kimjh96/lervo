import { scanSnapshotIds } from "./scan-snapshot-ids.js";
import type {
  RepositoryKnowledgeScan,
  RepositorySource,
  RepositorySourceUnitIdentity,
} from "./types.js";

function evidenceSource(source: RepositorySource): boolean {
  return source.kind === "execution_event" || source.kind === "verification_result";
}

/**
 * The scan of the repository alone, as a scan that was given no evidence makes it (ADR-0934).
 * Evidence is the last retention class (ADR-0544) and is skipped once the repository's files fill
 * the file count (ADR-0554), so it never took a repository file's place: leaving it out is exact.
 * A scan that holds no evidence and skipped none is returned as it is.
 */
export function scanWithoutEvidence(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
): RepositoryKnowledgeScan<RepositorySourceUnitIdentity> {
  const evidence = scan.sources.filter(evidenceSource);
  const { observedOnly } = scan.retention;
  if (evidence.length === 0 && scan.skippedForBudget.count === observedOnly.count) return scan;
  const released = evidence.filter((source) => source.contentRetention === "observed_only");
  const remaining = {
    count: observedOnly.count - released.length,
    bytes: observedOnly.bytes - released.reduce((total, source) => total + source.byteCount, 0),
    classes: observedOnly.classes.filter((value) => value !== "execution_evidence"),
  };
  const evidenceIds = new Set(evidence.map((source) => source.sourceId));
  const sources = scan.sources.filter((source) => !evidenceSource(source));
  const units = scan.units.filter((unit) => !evidenceIds.has(unit.sourceId));
  return {
    ...scan,
    ...scanSnapshotIds({ sources, units }),
    // Only evidence is skipped for the file count, so what stays skipped is what stays observed.
    skippedForBudget: remaining,
    retention: { observedOnly: { ...remaining, classes: [...remaining.classes] } },
    inventoryCoverage: {
      ...scan.inventoryCoverage,
      included: scan.inventoryCoverage.included - evidence.length,
      includedBytes:
        scan.inventoryCoverage.includedBytes -
        evidence.reduce((total, source) => total + source.byteCount, 0),
    },
    sources,
    units,
  };
}
