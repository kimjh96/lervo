import { bySourcePath, KeptScanIndex, type ScanSourceChanges } from "./kept-scan-index.js";
import type { PreparationCacheStore } from "./preparation-cache-shards.js";
import type { PreparedCorpusKey } from "./prepared-corpus.js";
import { nameRepositoryKnowledgePublication } from "./publication-snapshot.js";
import type { RepositoryScanFingerprint } from "./scan-fingerprint.js";
import { scanInventoryCoverage } from "./scan-inventory.js";
import { sourceWithoutText } from "./scan-snapshot-ids.js";
import { nameScanUnitLookup } from "./scan-unit-lookup.js";
import { snapshotGroupOf } from "./snapshot-groups.js";
import {
  restoredRepositoryScanFingerprint,
  storedRepositoryScanFingerprint,
  type StoredRepositoryScanFingerprint,
} from "./stored-scan-fingerprint.js";
import type {
  RepositoryKnowledgePolicy,
  RepositoryKnowledgeScan,
  RepositorySource,
  RepositorySourceUnitIdentity,
  UnstoredPreparationCache,
} from "./types.js";

/** Changes whenever a field or its meaning changes, so an older witness never loads. */
const KEPT_SCAN_SCHEMA_VERSION = 2;
const GROUP_NAME_RADIX = 16;
const GROUP_NAME_DIGITS = 2;

type IdentityScan = RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;

/** What a scan says apart from its sources and units; an edit of included text moves none of it. */
type ScanFields = Pick<
  IdentityScan,
  | "schemaVersion"
  | "projectId"
  | "policyId"
  | "scannerBuild"
  | "coverage"
  | "skippedForBudget"
  | "retention"
  | "generatedPathsLeftOut"
>;

/**
 * A scan as it is kept between commands: enough to make the scan of the repository after an edit
 * from the edited files alone (ADR-1163).
 */
export interface KeptRepositoryScan {
  index: KeptScanIndex;
  fields: ScanFields;
  /** The snapshot group of each source, in the scan's order; a group keeps its own in that order. */
  sourceGroups: Uint8Array;
  fingerprint: RepositoryScanFingerprint;
}

/** Which kept scan stands in for a scan: the same code, inputs, and repository made it. */
interface KeptScanWitness
  extends PreparedCorpusKey, Pick<KeptRepositoryScan, "fields" | "sourceGroups"> {
  schemaVersion: typeof KEPT_SCAN_SCHEMA_VERSION;
  snapshotId: string;
  fingerprint: StoredRepositoryScanFingerprint;
}

function groupCode(path: string): number {
  return Number.parseInt(snapshotGroupOf(path), GROUP_NAME_RADIX);
}

/** What to keep of a finished scan, or null for one whose edit a full scan has to judge. */
export function keptRepositoryScan(
  scan: IdentityScan,
  fingerprint: RepositoryScanFingerprint,
): KeptRepositoryScan | null {
  const index = KeptScanIndex.of(scan);
  if (index === null) return null;
  const { schemaVersion, projectId, policyId, scannerBuild } = scan;
  const { coverage, skippedForBudget, retention, generatedPathsLeftOut } = scan;
  return {
    index,
    fields: {
      ...{ schemaVersion, projectId, policyId, scannerBuild },
      ...{ coverage, skippedForBudget, retention, generatedPathsLeftOut },
    },
    sourceGroups: Uint8Array.from(scan.sources, ({ path }) => groupCode(path)),
    fingerprint,
  };
}

/**
 * Stores a kept scan: its groups, and once they are stored the witness that names them. Stores
 * nothing when a file was written too recently for its stamp to vouch for its bytes; the scan that
 * is stored then stays, and the next command follows the changes since that one.
 */
export async function storeRepositoryScan(
  store: PreparationCacheStore,
  { index, fields, sourceGroups, fingerprint }: KeptRepositoryScan,
  key: PreparedCorpusKey,
  /** What the store held before, if this scan follows it. */
  earlier?: KeptRepositoryScan,
): Promise<UnstoredPreparationCache[]> {
  const stored = storedRepositoryScanFingerprint(fingerprint);
  if (stored === null) return [];
  // Groups that did not move are written again only where a record says that they were not stored.
  const groups = earlier?.index.snapshotId === index.snapshotId ? null : index.projection();
  const unstoredGroups = await store.write([["kept-scan", groups]]);
  if (unstoredGroups.length > 0) return unstoredGroups;
  const witness: KeptScanWitness = {
    schemaVersion: KEPT_SCAN_SCHEMA_VERSION,
    ...key,
    snapshotId: index.snapshotId,
    fingerprint: stored,
    fields,
    sourceGroups,
  };
  return store.write([["kept-scan-witness", { header: witness, entries: [] }]]);
}

/** The scan an earlier command kept under the same code and inputs, or null. */
export async function storedRepositoryScan(
  store: PreparationCacheStore,
  key: PreparedCorpusKey,
  policy: RepositoryKnowledgePolicy,
): Promise<KeptRepositoryScan | null> {
  const witness = (await store.read("kept-scan-witness"))?.header as
    Partial<KeptScanWitness> | null | undefined;
  if (
    witness?.schemaVersion !== KEPT_SCAN_SCHEMA_VERSION ||
    witness.build !== key.build ||
    witness.inputs !== key.inputs ||
    witness.snapshotId === undefined ||
    witness.fingerprint === undefined ||
    witness.fields === undefined ||
    !(witness.sourceGroups instanceof Uint8Array)
  )
    return null;
  const index = KeptScanIndex.restored(await store.read("kept-scan"), witness.snapshotId);
  if (index === null) return null;
  const { fields, sourceGroups } = witness;
  const fingerprint = restoredRepositoryScanFingerprint(witness.fingerprint, policy);
  return { index, fields, sourceGroups, fingerprint };
}

/** Whether a scan holds or defers this source's text: not a resource or a file it only lists. */
export function keptText(source: RepositorySource): source is RepositorySource & {
  contentHash: string;
} {
  return source.status === "included" && source.reason === undefined && source.contentHash !== null;
}

/** The kept scan's sources in its order, without their texts. */
export function keptScanSources({ index, sourceGroups }: KeptRepositoryScan): RepositorySource[] {
  const groups = new Map(
    [...index.sourcesByGroup()].map(([name, sources]) => [name, sources.values()]),
  );
  return Array.from(sourceGroups, (group) => {
    const name = group.toString(GROUP_NAME_RADIX).padStart(GROUP_NAME_DIGITS, "0");
    return groups.get(name)!.next().value!;
  });
}

/**
 * A kept scan after its changes, with its sources, none of which has its text: those of `earlier`,
 * given in its order as `sources`, but for the ones that went, and the placed ones among them.
 */
export function keptScanChanged(
  earlier: KeptRepositoryScan,
  sources: readonly RepositorySource[],
  now: Pick<KeptRepositoryScan, "index" | "fingerprint">,
  { placed, gone }: ScanSourceChanges,
): { kept: KeptRepositoryScan; sources: RepositorySource[] } {
  if (placed.length === 0 && gone.length === 0)
    return { kept: { ...earlier, ...now }, sources: [...sources] };
  const left = new Set([...gone, ...placed.map(({ source }) => source.path)]);
  const rows = sources.flatMap((source, position) =>
    left.has(source.path) ? [] : [{ source, group: earlier.sourceGroups[position]! }],
  );
  for (const { source } of placed)
    rows.push({ source: sourceWithoutText(source), group: groupCode(source.path) });
  // Sorting what is in order but for a few rows compares each about once.
  rows.sort((left, right) => bySourcePath(left.source, right.source));
  return {
    kept: { ...earlier, ...now, sourceGroups: Uint8Array.from(rows, ({ group }) => group) },
    sources: rows.map(({ source }) => source),
  };
}

/**
 * The whole scan that `kept` describes, with these sources and its keys in a full scan's order,
 * which the inventory a structural publication writes follows. Its units are read from the index when
 * they are first asked for: most commands ask for none of them.
 */
export function repositoryScanOfKept(
  { index, fields }: KeptRepositoryScan,
  sources: RepositorySource[],
): IdentityScan {
  let units: RepositorySourceUnitIdentity[] | undefined;
  const scan: IdentityScan = {
    schemaVersion: fields.schemaVersion,
    projectId: fields.projectId,
    policyId: fields.policyId,
    scannerBuild: fields.scannerBuild,
    snapshotId: index.snapshotId,
    contentSnapshotId: index.contentSnapshotId(),
    coverage: fields.coverage,
    skippedForBudget: fields.skippedForBudget,
    retention: fields.retention,
    inventoryCoverage: scanInventoryCoverage(sources, fields.coverage),
    sources,
    get units() {
      return (units ??= index.identities());
    },
    generatedPathsLeftOut: fields.generatedPathsLeftOut,
  };
  nameRepositoryKnowledgePublication(scan, index.publicationSnapshotId());
  // A scan makes a unit at least of the whole of each text it holds, and of nothing else.
  nameScanUnitLookup(scan, { held: (asked) => index.held(asked), hasUnitOf: keptText });
  return scan;
}
