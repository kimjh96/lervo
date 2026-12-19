import { RepositoryScanObservations } from "../src/scan-observations.js";
import type { RepositoryKnowledgeScanInput } from "../src/scanner-intake.js";
import { scanRepositoryKnowledgeFingerprinted } from "../src/scanner.js";
import type { SourceUnitCache } from "../src/source-unit-cache.js";
import type { RepositoryKnowledgeScan, RepositorySourceUnitIdentity } from "../src/types.js";

/** A scan that takes its units from `cache`, as a query preparation does (ADR-0842). */
export async function scanWithUnitCache(
  input: RepositoryKnowledgeScanInput,
  cache: SourceUnitCache,
): Promise<RepositoryKnowledgeScan<RepositorySourceUnitIdentity>> {
  return (
    await scanRepositoryKnowledgeFingerprinted(
      input,
      new RepositoryScanObservations(Date.now),
      cache,
    )
  ).scan;
}

/** A scan as a query reads it: each unit's identity, version, source, and kind. */
export function unitIdentities(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
): RepositoryKnowledgeScan<RepositorySourceUnitIdentity> {
  return {
    ...scan,
    units: scan.units.map(({ unitId, unitVersionId, sourceId, unitKind }) => ({
      unitId,
      unitVersionId,
      sourceId,
      unitKind,
    })),
  };
}
