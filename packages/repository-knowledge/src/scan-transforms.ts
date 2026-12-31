import { basename } from "node:path";

import { canonicalJson, sha256, stableId } from "./integrity.js";
import { inOneOrder } from "@lervo/name-order-contract";
import {
  agentArtifactFields,
  repositorySourceKindForPath,
  repositorySourceClassificationForPath,
} from "./repository-source-classification.js";
import { extractUnits, wholeSourceUnit } from "./repository-source-units.js";
import { observedOnlySource } from "./scan-retention.js";
import { scanSnapshotIds, snapshotSourceJson, sourceWithoutText } from "./scan-snapshot-ids.js";
import type {
  RepositoryKnowledgeScan,
  RepositorySource,
  RepositorySourceUnit,
  RepositorySourceUnitIdentity,
} from "./types.js";
import { RepositoryKnowledgeError } from "./types.js";

export function serializableScan(
  scan: RepositoryKnowledgeScan,
): Omit<RepositoryKnowledgeScan, "generatedPathsLeftOut"> {
  const { generatedPathsLeftOut: _leftOut, ...held } = scan;
  return {
    ...held,
    sources: scan.sources.map(sourceWithoutText),
  };
}

/** A projection keeps the units it was given and extracts whole ones for the sources it changes. */
type ProjectedScan<Unit extends RepositorySourceUnitIdentity> = RepositoryKnowledgeScan<
  Unit | RepositorySourceUnit
>;

/**
 * The scan's two snapshot IDs over its current sources and units. Each digests the whole scan, so a
 * batch of projections computes them once at the end instead of once per changed source.
 */
function withSnapshotIds<Unit extends RepositorySourceUnitIdentity>(
  scan: RepositoryKnowledgeScan<Unit>,
): RepositoryKnowledgeScan<Unit> {
  return { ...scan, ...scanSnapshotIds(scan) };
}

export function relocateRepositoryKnowledgeScanSource<
  Unit extends RepositorySourceUnitIdentity,
>(input: {
  scan: RepositoryKnowledgeScan<Unit>;
  fromPath: string;
  toPath: string;
}): ProjectedScan<Unit> {
  return withSnapshotIds(relocateSource(input.scan, input));
}

/** Moves of several sources in order; the snapshot IDs are computed once, after the last move. */
export function relocateRepositoryKnowledgeScanSources<Unit extends RepositorySourceUnitIdentity>(
  scan: RepositoryKnowledgeScan<Unit>,
  moves: ReadonlyArray<{ fromPath: string; toPath: string }>,
): ProjectedScan<Unit> {
  if (moves.length === 0) return scan;
  return withSnapshotIds(
    moves.reduce<ProjectedScan<Unit>>((current, move) => relocateSource(current, move), scan),
  );
}

/** One move without its snapshot IDs, which the caller computes. */
function relocateSource<Unit extends RepositorySourceUnitIdentity>(
  scan: RepositoryKnowledgeScan<Unit>,
  move: { fromPath: string; toPath: string },
): ProjectedScan<Unit> {
  const input = { scan, ...move };
  const source = input.scan.sources.find((item) => item.path === input.fromPath);
  if (
    source?.status !== "included" ||
    source.content === undefined ||
    source.contentHash === null ||
    input.scan.sources.some((item) => item.path === input.toPath)
  ) {
    throw new RepositoryKnowledgeError(
      "knowledge_reconciliation_conflict",
      "The document move cannot be projected onto the current scan.",
    );
  }
  const identityPath = source.identityPath ?? source.path;
  const sources = input.scan.sources
    .map((item): RepositorySource =>
      item.sourceId === source.sourceId
        ? {
            sourceId: item.sourceId,
            path: input.toPath,
            identityPath,
            kind: repositorySourceKindForPath(input.toPath),
            ...agentArtifactFields(input.toPath),
            status: item.status,
            classification: repositorySourceClassificationForPath(input.toPath),
            byteCount: item.byteCount,
            contentHash: item.contentHash,
            ...(item.reason === undefined ? {} : { reason: item.reason }),
            ...(item.content === undefined ? {} : { content: item.content }),
            ...(item.origin === undefined ? {} : { origin: item.origin }),
          }
        : item,
    )
    .sort((left, right) => inOneOrder(left.path, right.path));
  const units = input.scan.units
    .map((item) =>
      item.sourceId === source.sourceId
        ? {
            ...item,
            path: input.toPath,
            ...(item.unitKind === "file" ? { title: basename(input.toPath) } : {}),
          }
        : item,
    )
    .sort(
      (left, right) =>
        inOneOrder(left.unitId, right.unitId) ||
        inOneOrder(left.unitVersionId, right.unitVersionId),
    );
  return { ...input.scan, sources, units };
}

export function splitRepositoryKnowledgeScanSource(input: {
  scan: RepositoryKnowledgeScan;
  sourcePath: string;
  destinationPath: string;
  sourceContent: string;
  destinationContent: string;
}): RepositoryKnowledgeScan {
  const source = input.scan.sources.find((item) => item.path === input.sourcePath);
  if (
    source?.status !== "included" ||
    source.content === undefined ||
    source.contentHash === null ||
    input.scan.sources.some((item) => item.path === input.destinationPath) ||
    input.sourceContent.length === 0 ||
    input.destinationContent.length === 0
  )
    throw new RepositoryKnowledgeError(
      "knowledge_reconciliation_conflict",
      "The document split cannot be projected onto the current scan.",
    );
  const updatedSource: RepositorySource & { content: string; contentHash: string } = {
    sourceId: source.sourceId,
    path: source.path,
    ...(source.identityPath === undefined ? {} : { identityPath: source.identityPath }),
    kind: source.kind,
    status: "included",
    classification: source.classification,
    byteCount: Buffer.byteLength(input.sourceContent),
    contentHash: sha256(input.sourceContent),
    content: input.sourceContent,
  };
  const destinationSource: RepositorySource & { content: string; contentHash: string } = {
    sourceId: stableId("src", { projectId: input.scan.projectId, path: input.destinationPath }),
    path: input.destinationPath,
    kind: repositorySourceKindForPath(input.destinationPath),
    ...agentArtifactFields(input.destinationPath),
    status: "included",
    classification: repositorySourceClassificationForPath(input.destinationPath),
    byteCount: Buffer.byteLength(input.destinationContent),
    contentHash: sha256(input.destinationContent),
    content: input.destinationContent,
  };
  const sources = [
    ...input.scan.sources.filter((item) => item.sourceId !== source.sourceId),
    updatedSource,
    destinationSource,
  ].sort((left, right) => inOneOrder(left.path, right.path));
  const units = [
    ...input.scan.units.filter((item) => item.sourceId !== source.sourceId),
    ...extractUnits(input.scan.projectId, updatedSource),
    ...extractUnits(input.scan.projectId, destinationSource),
  ].sort(
    (left, right) =>
      inOneOrder(left.unitId, right.unitId) || inOneOrder(left.unitVersionId, right.unitVersionId),
  );
  return {
    ...input.scan,
    ...scanSnapshotIds({ sources, units }),
    inventoryCoverage: {
      ...input.scan.inventoryCoverage,
      included: input.scan.inventoryCoverage.included + 1,
    },
    sources,
    units,
  };
}

function observedOnlyByteChange(
  scan: Pick<RepositoryKnowledgeScan, "skippedForBudget" | "retention">,
  delta: number,
): Pick<RepositoryKnowledgeScan, "skippedForBudget" | "retention"> {
  const { observedOnly } = scan.retention;
  return {
    skippedForBudget: { ...scan.skippedForBudget, bytes: scan.skippedForBudget.bytes + delta },
    retention: { observedOnly: { ...observedOnly, bytes: observedOnly.bytes + delta } },
  };
}

export function upsertRepositoryKnowledgeScanSource<
  Unit extends RepositorySourceUnitIdentity,
>(input: {
  scan: RepositoryKnowledgeScan<Unit>;
  path: string;
  content: string;
}): ProjectedScan<Unit> {
  const scan = upsertSource(input.scan, input);
  return scan === input.scan ? scan : withSnapshotIds(scan);
}

/**
 * Replacements of several sources in order; the snapshot IDs are computed once, after the last one.
 * A layout migration projects every moved and rewritten document this way, which made planning
 * quadratic in the number of changed documents when each replacement digested the whole scan.
 */
export function upsertRepositoryKnowledgeScanSources<Unit extends RepositorySourceUnitIdentity>(
  scan: RepositoryKnowledgeScan<Unit>,
  changes: ReadonlyArray<{ path: string; content: string }>,
): ProjectedScan<Unit> {
  if (changes.length === 0) return scan;
  const changed = changes.reduce<ProjectedScan<Unit>>(
    (current, change) => upsertSource(current, change),
    scan,
  );
  return changed === scan ? scan : withSnapshotIds(changed);
}

/** One replacement without its snapshot IDs, which the caller computes. */
function upsertSource<Unit extends RepositorySourceUnitIdentity>(
  scan: RepositoryKnowledgeScan<Unit>,
  change: { path: string; content: string },
): ProjectedScan<Unit> {
  const input = { scan, ...change };
  const existing = input.scan.sources.find((item) => item.path === input.path);
  // An observed-only source stays observed-only. If the new size moves the retention boundary, the
  // real rescan differs and digest comparison fails instead of inventing retained units. A deferred
  // one is replaced like a held one: its text could be read, and the caller gives the new one.
  const observedOnly = existing !== undefined && observedOnlySource(existing);
  if (
    existing !== undefined &&
    (existing.status !== "included" ||
      (existing.content === undefined && existing.contentRetention === undefined) ||
      existing.contentHash === null)
  ) {
    throw new RepositoryKnowledgeError(
      "knowledge_reconciliation_conflict",
      "The instruction bridge target cannot be projected safely onto the current scan.",
    );
  }
  const source: RepositorySource & { content: string; contentHash: string } = {
    sourceId:
      existing?.sourceId ?? stableId("src", { projectId: input.scan.projectId, path: input.path }),
    path: input.path,
    ...(existing?.identityPath === undefined ? {} : { identityPath: existing.identityPath }),
    kind: repositorySourceKindForPath(input.path),
    ...agentArtifactFields(input.path),
    status: "included",
    classification: repositorySourceClassificationForPath(input.path),
    byteCount: Buffer.byteLength(input.content),
    contentHash: sha256(input.content),
    content: input.content,
  };
  const { content: _content, ...observedMetadata } = source;
  const replacement: RepositorySource = observedOnly
    ? { ...observedMetadata, contentRetention: "observed_only" }
    : source;
  // The scan already holds this very source, its text by its hash: its units and IDs are the same.
  if (existing !== undefined && snapshotSourceJson(existing) === snapshotSourceJson(replacement))
    return input.scan;
  const sources = [
    ...input.scan.sources.filter((item) => item.path !== input.path),
    replacement,
  ].sort((left, right) => inOneOrder(left.path, right.path));
  const units = [
    ...input.scan.units.filter((item) => item.sourceId !== existing?.sourceId),
    ...(observedOnly
      ? [wholeSourceUnit(input.scan.projectId, source)]
      : extractUnits(input.scan.projectId, source)),
  ].sort(
    (left, right) =>
      inOneOrder(left.unitId, right.unitId) || inOneOrder(left.unitVersionId, right.unitVersionId),
  );
  return {
    ...input.scan,
    ...(observedOnly && existing !== undefined
      ? observedOnlyByteChange(input.scan, source.byteCount - existing.byteCount)
      : {}),
    inventoryCoverage: {
      ...input.scan.inventoryCoverage,
      included: input.scan.inventoryCoverage.included + (existing === undefined ? 1 : 0),
      includedBytes:
        input.scan.inventoryCoverage.includedBytes - (existing?.byteCount ?? 0) + source.byteCount,
    },
    sources,
    units,
  };
}

export function mergeRepositoryKnowledgeScanSources(input: {
  scan: RepositoryKnowledgeScan;
  sourcePath: string;
  destinationPath: string;
  destinationContent: string;
}): RepositoryKnowledgeScan {
  const source = input.scan.sources.find((item) => item.path === input.sourcePath);
  const destination = input.scan.sources.find((item) => item.path === input.destinationPath);
  if (
    source?.status !== "included" ||
    source.content === undefined ||
    source.contentHash === null ||
    destination?.status !== "included" ||
    destination.content === undefined ||
    destination.contentHash === null ||
    source.sourceId === destination.sourceId ||
    input.destinationContent.length === 0
  )
    throw new RepositoryKnowledgeError(
      "knowledge_reconciliation_conflict",
      "The document merge cannot be projected onto the current scan.",
    );
  const updatedDestination: RepositorySource & { content: string; contentHash: string } = {
    sourceId: destination.sourceId,
    path: destination.path,
    ...(destination.identityPath === undefined ? {} : { identityPath: destination.identityPath }),
    kind: destination.kind,
    status: "included",
    classification: destination.classification,
    byteCount: Buffer.byteLength(input.destinationContent),
    contentHash: sha256(input.destinationContent),
    content: input.destinationContent,
  };
  const sources = [
    ...input.scan.sources.filter(
      (item) => item.sourceId !== source.sourceId && item.sourceId !== destination.sourceId,
    ),
    updatedDestination,
  ].sort((left, right) => inOneOrder(left.path, right.path));
  const units = [
    ...input.scan.units.filter(
      (item) => item.sourceId !== source.sourceId && item.sourceId !== destination.sourceId,
    ),
    ...extractUnits(input.scan.projectId, updatedDestination),
  ].sort(
    (left, right) =>
      inOneOrder(left.unitId, right.unitId) || inOneOrder(left.unitVersionId, right.unitVersionId),
  );
  return {
    ...input.scan,
    ...scanSnapshotIds({ sources, units }),
    inventoryCoverage: {
      ...input.scan.inventoryCoverage,
      included: input.scan.inventoryCoverage.included - 1,
    },
    sources,
    units,
  };
}

export function scanDigest(scan: RepositoryKnowledgeScan): string {
  return sha256(canonicalJson(serializableScan(scan)));
}
