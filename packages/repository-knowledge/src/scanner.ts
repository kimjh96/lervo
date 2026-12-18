import { resolve } from "node:path";

import { canonicalJson, sha256, stableId } from "./integrity.js";
import { withProcessCostScope } from "./process-cost-observation.js";
import { RepositoryScanFingerprintRecorder, repositoryScanWalkable } from "./scan-fingerprint.js";
import { repositoryScanSignal } from "./scan-abandonment.js";
import { RepositoryScanObservations } from "./scan-observations.js";
import { reuseRepositoryKnowledgeScan, type FingerprintedScan } from "./scan-reuse.js";
import { extractScanUnits, memoizedScanUnits, type ScanUnitSupply } from "./scanner-units.js";
import {
  readRepositoryKnowledgeSources,
  type RepositoryKnowledgeScanInput,
} from "./scanner-intake.js";
import {
  RepositoryKnowledgeError,
  type RepositoryKnowledgeScan,
  type RepositorySourceUnit,
  type RepositorySourceUnitIdentity,
} from "./types.js";

/** Attempts per scan when another writer moves the revision or a file under it. */
const REPOSITORY_KNOWLEDGE_SCAN_ATTEMPTS = 3;

/**
 * A scan only reads, so one that saw a concurrent commit, replica pull, or edit is repeated
 * against the new state. A repository that keeps moving still fails with `source_bytes_changed`.
 */
export async function scanRepositoryKnowledge(
  input: RepositoryKnowledgeScanInput,
): Promise<RepositoryKnowledgeScan> {
  // ADR-0832: a scan inside a run that abandons its scans listens to that run's signal too.
  const signal = repositoryScanSignal(input.signal);
  const scanned = signal === undefined || signal === input.signal ? input : { ...input, signal };
  const observations = new RepositoryScanObservations(Date.now);
  return reuseRepositoryKnowledgeScan(scanned, observations, (recordFingerprint) =>
    scanRepositoryKnowledgeWithRetries(scanned, recordFingerprint, observations, memoizedScanUnits),
  );
}

/**
 * A fresh scan and its fingerprint, for a caller that keeps what it derives from the scan beyond
 * this process (ADR-0837). The fingerprint is null when an input cannot be observed again exactly.
 * The scan reads what `observations` already holds, such as a missed reuse check's listings, and
 * takes the units of an ordinary source from `units` (ADR-0842).
 */
export async function scanRepositoryKnowledgeFingerprinted<
  Unit extends RepositorySourceUnitIdentity,
>(
  input: RepositoryKnowledgeScanInput,
  observations: RepositoryScanObservations,
  units: ScanUnitSupply<Unit>,
): Promise<FingerprintedScan<Unit | RepositorySourceUnit>> {
  const signal = repositoryScanSignal(input.signal);
  return scanRepositoryKnowledgeWithRetries(
    signal === undefined || signal === input.signal ? input : { ...input, signal },
    true,
    observations,
    units,
  );
}

async function scanRepositoryKnowledgeWithRetries<Unit extends RepositorySourceUnitIdentity>(
  input: RepositoryKnowledgeScanInput,
  recordFingerprint: boolean,
  observations: RepositoryScanObservations,
  units: ScanUnitSupply<Unit>,
): Promise<FingerprintedScan<Unit | RepositorySourceUnit>> {
  for (let attempt = 1; ; attempt += 1) {
    // A repeated attempt follows a change under the scan, so it observes the repository anew.
    const observed = attempt === 1 ? observations : observations.again();
    input.signal?.throwIfAborted();
    const fingerprint = recordFingerprint
      ? new RepositoryScanFingerprintRecorder(
          resolve(input.repositoryRoot),
          input.projectId,
          repositoryScanWalkable(input.policy),
        )
      : undefined;
    try {
      const scan = await withProcessCostScope("scan", () =>
        scanRepositoryKnowledgeOnce(input, observed, fingerprint, units),
      );
      return { scan, fingerprint: fingerprint?.finish() ?? null };
    } catch (error) {
      if (
        attempt >= REPOSITORY_KNOWLEDGE_SCAN_ATTEMPTS ||
        !(error instanceof RepositoryKnowledgeError) ||
        error.code !== "source_bytes_changed"
      )
        throw error;
    }
  }
}

async function scanRepositoryKnowledgeOnce<Unit extends RepositorySourceUnitIdentity>(
  input: RepositoryKnowledgeScanInput,
  observations: RepositoryScanObservations,
  fingerprint: RepositoryScanFingerprintRecorder | undefined,
  supply: ScanUnitSupply<Unit>,
): Promise<RepositoryKnowledgeScan<Unit | RepositorySourceUnit>> {
  const {
    sources,
    observedUnits,
    supplementalByPath,
    sourceLineages,
    coverage,
    skippedForBudget,
    retention,
  } = await readRepositoryKnowledgeSources(input, observations, fingerprint);
  input.signal?.throwIfAborted();
  sources.sort((left, right) => left.path.localeCompare(right.path));
  if (new Set(sources.map((source) => source.sourceId)).size !== sources.length) {
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      "Document move lineage and the current source path conflict under the same source identity.",
    );
  }
  const { included, units } = await extractScanUnits({
    scan: input,
    sources,
    supplementalByPath,
    fingerprint,
    supply,
  });
  units.push(...observedUnits);
  // Unit ids are lowercase hexadecimal after one prefix, so code-unit order is the order a locale
  // comparison gave before ADR-0842 and the snapshot ids stay the same; it costs no collation.
  units.sort(
    (left, right) =>
      codeUnitOrder(left.unitId, right.unitId) ||
      codeUnitOrder(left.unitVersionId, right.unitVersionId),
  );
  for (const lineage of sourceLineages.records.filter((item) => item.activeTerminal)) {
    const source = included.find((item) => item.path === lineage.value.toPath);
    if (source?.contentHash !== lineage.value.sourceContentHash) continue;
    const sourceUnitIds = units
      .filter((item) => item.sourceId === source.sourceId)
      .map((item) => item.unitId)
      .sort();
    const bindingDigest = sha256(canonicalJson(sourceUnitIds));
    if (
      sourceUnitIds.length !== lineage.value.sourceUnitCount ||
      bindingDigest !== lineage.value.sourceUnitBindingDigest
    ) {
      throw new RepositoryKnowledgeError(
        "knowledge_source_unsafe",
        `The document move lineage ${lineage.value.lineageId} source-unit binding differs from the current exact moved bytes (${sourceUnitIds.length}/${lineage.value.sourceUnitCount}, ${bindingDigest}/${lineage.value.sourceUnitBindingDigest}).`,
      );
    }
  }
  // A deferred source names the same bytes as a held one (ADR-0831), so identities ignore the mark.
  const snapshotMaterials = sources.map(({ content: _content, ...source }) => {
    if (source.contentRetention !== "deferred") return source;
    const { contentRetention: _deferred, ...held } = source;
    return held;
  });
  const contentSnapshotMaterials = snapshotMaterials.filter(
    (source) =>
      source.kind !== "revision_metadata" &&
      source.kind !== "verification_result" &&
      source.kind !== "execution_event",
  );
  const contentUnitVersions = units
    .filter(
      (unit) =>
        unit.unitKind !== "revision" &&
        unit.unitKind !== "verification" &&
        unit.unitKind !== "event",
    )
    .map((unit) => unit.unitVersionId);
  return {
    schemaVersion: 1,
    projectId: input.projectId,
    policyId: input.policy.policyId,
    scannerBuild: "repository-scanner-v1",
    snapshotId: stableId("ksnap", {
      sources: snapshotMaterials,
      units: units.map((item) => item.unitVersionId),
    }),
    contentSnapshotId: stableId("ksnap", {
      sources: contentSnapshotMaterials,
      units: contentUnitVersions,
    }),
    coverage,
    skippedForBudget,
    retention,
    inventoryCoverage: {
      included: sources.filter((source) => source.status === "included").length,
      excluded: sources.filter((source) => source.status === "excluded").length,
      unsupported: sources.filter((source) => source.status === "unsupported").length,
      includedBytes: sources
        .filter((source) => source.status === "included")
        .reduce((total, source) => total + source.byteCount, 0),
      complete: coverage === "complete",
    },
    sources,
    units,
  };
}

function codeUnitOrder(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export {
  repositorySourceKindForPath,
  repositorySourceClassificationForPath,
  repositoryPathCanRemainIncluded,
} from "./repository-source-classification.js";
export {
  serializableScan,
  scanDigest,
  relocateRepositoryKnowledgeScanSource,
  relocateRepositoryKnowledgeScanSources,
  splitRepositoryKnowledgeScanSource,
  upsertRepositoryKnowledgeScanSource,
  upsertRepositoryKnowledgeScanSources,
  mergeRepositoryKnowledgeScanSources,
} from "./scan-transforms.js";
