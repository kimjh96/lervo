import { KeptScanIndex } from "./kept-scan-index.js";
import type { PreparationCacheStore } from "./preparation-cache-shards.js";
import type { PreparedCorpusKey } from "./prepared-corpus.js";
import { nameRepositoryKnowledgePublication } from "./publication-snapshot.js";
import {
  restoredRepositoryScanFingerprint,
  storedRepositoryScanFingerprint,
  type RepositoryScanFingerprint,
  type StoredRepositoryScanFingerprint,
} from "./scan-fingerprint.js";
import { scanInventoryCoverage } from "./scan-inventory.js";
import { snapshotGroupOf } from "./snapshot-groups.js";
import type {
  RepositoryKnowledgePolicy,
  RepositoryKnowledgeScan,
  RepositorySource,
  RepositorySourceUnitIdentity,
  UnstoredPreparationCache,
} from "./types.js";

/** Changes whenever a field or its meaning changes, so an older witness never loads. */
const KEPT_SCAN_SCHEMA_VERSION = 1;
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
    sourceGroups: Uint8Array.from(scan.sources, ({ path }) =>
      Number.parseInt(snapshotGroupOf(path), GROUP_NAME_RADIX),
    ),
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
  return scan;
}
