import { describe, expect, it } from "vitest";

import { sha256, stableId } from "../src/integrity.js";
import { KeptScanIndex } from "../src/kept-scan-index.js";
import { legacyPublicationSnapshotId, namesScan } from "../src/legacy-snapshot-ids.js";
import { repositoryKnowledgePublicationSnapshotId } from "../src/publication-snapshot.js";
import { scanSnapshotIds } from "../src/scan-snapshot-ids.js";
import { SNAPSHOT_ID_SCHEME, snapshotGroupOf } from "../src/snapshot-groups.js";
import type {
  RepositoryKnowledgeScan,
  RepositorySource,
  RepositorySourceUnitIdentity,
} from "../src/types.js";

type Scan = RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;

function source(path: string, text: string, kind: RepositorySource["kind"] = "code") {
  return {
    sourceId: stableId("src", path),
    path,
    kind,
    status: "included",
    classification: "ordinary",
    byteCount: text.length,
    contentHash: sha256(text),
    content: text,
  } satisfies RepositorySource;
}

function unitsOf({ sourceId, contentHash, kind }: RepositorySource) {
  const kinds: RepositorySourceUnitIdentity["unitKind"][] =
    kind === "revision_metadata" ? ["revision"] : ["file", "markdown_section", "markdown_section"];
  return kinds.map((unitKind, position) => {
    const unitId = stableId("unit", { sourceId, position });
    return { unitId, unitVersionId: stableId("uv", { unitId, contentHash }), sourceId, unitKind };
  });
}

function scanOf(sources: RepositorySource[]): Scan {
  const units = sources
    .flatMap(unitsOf)
    .sort((left, right) => (left.unitId < right.unitId ? -1 : 1));
  return {
    schemaVersion: 1,
    projectId: "prj_keptscanindex",
    policyId: "policy",
    scannerBuild: "repository-scanner-v1",
    coverage: "complete",
    sources,
    units,
    ...scanSnapshotIds({ sources, units }),
  } as Scan;
}

const paths = Array.from({ length: 400 }, (_, index) => `src/${String(index).padStart(3, "0")}.ts`);
const revision = source(".git/HEAD", "revision one", "revision_metadata");
const sources = [revision, ...paths.map((path) => source(path, `text of ${path}`))];
const scan = scanOf(sources);
const edited = source(paths[7]!, "edited text");
const editedScan = scanOf(sources.map((held) => (held.path === edited.path ? edited : held)));

const digests = (index: KeptScanIndex) =>
  new Map(index.projection().entries.map(([key]) => [key.split("\0")[0]!, key]));

describe("snapshot ids by group", () => {
  // Stored bundles and corpora hold these ids. When what an id covers changes, its scheme moves too.
  it("are the ones scheme 2 gave this scan when it was defined", () => {
    expect(SNAPSHOT_ID_SCHEME).toBe(2);
    expect({
      scan: scan.snapshotId,
      content: scan.contentSnapshotId,
      publication: repositoryKnowledgePublicationSnapshotId(scan),
    }).toEqual({
      scan: "ksnap_c19088a33af5c43c575a27a4",
      content: "ksnap_40c2f4667983c7d76139a165",
      publication: "ksnap_e4a168c3ac09e7fc33e9120c",
    });
  });

  it("moves the digests of the edited source's group alone", () => {
    const before = digests(KeptScanIndex.of(scan)!);
    const after = digests(KeptScanIndex.of(editedScan)!);
    expect(before.size).toBeGreaterThan(100);
    expect([...after].filter(([name, key]) => before.get(name) !== key)).toEqual([
      [snapshotGroupOf(edited.path), after.get(snapshotGroupOf(edited.path))],
    ]);
  });

  it("gives an index that replaced a source every identity a scan of it gives", () => {
    const replaced = KeptScanIndex.of(scan)!.replacing([
      { source: edited, units: unitsOf(edited) },
    ])!;
    expect(replaced.projection()).toEqual(KeptScanIndex.of(editedScan)!.projection());
    expect(replaced.snapshotId).toBe(editedScan.snapshotId);
    expect(replaced.snapshotId).not.toBe(scan.snapshotId);
    expect(replaced.publicationSnapshotId()).toBe(
      repositoryKnowledgePublicationSnapshotId(editedScan),
    );
    expect(replaced.legacyPublicationSnapshotId()).toBe(legacyPublicationSnapshotId(editedScan));
  });

  it("keeps the content and publication ids when only the revision moves", () => {
    // One source shares the revision's group, whose digest therefore moves.
    const shared = Array.from({ length: 10_000 }, (_, index) => `src/shared-${index}.ts`).find(
      (path) => snapshotGroupOf(path) === snapshotGroupOf(revision.path),
    )!;
    const [one, two] = ["revision one", "revision two"].map((text) =>
      scanOf([source(revision.path, text, "revision_metadata"), source(shared, "held")]),
    );
    expect(two!.snapshotId).not.toBe(one!.snapshotId);
    expect(two!.contentSnapshotId).toBe(one!.contentSnapshotId);
    expect(repositoryKnowledgePublicationSnapshotId(two!)).toBe(
      repositoryKnowledgePublicationSnapshotId(one!),
    );
  });
});

describe("a kept index that has to give way to a scan", () => {
  it("is not restored without one of its groups, for another snapshot, or from schema 1", () => {
    const { header, entries } = KeptScanIndex.of(scan)!.projection();
    const restored = (projection: Parameters<typeof KeptScanIndex.restored>[0], id: string) =>
      KeptScanIndex.restored(projection, id)?.snapshotId ?? null;
    expect(restored({ header, entries }, scan.snapshotId)).toBe(scan.snapshotId);
    expect(restored({ header, entries: entries.slice(1) }, scan.snapshotId)).toBeNull();
    expect(restored({ header, entries }, editedScan.snapshotId)).toBeNull();
    expect(restored({ header: { schemaVersion: 1 }, entries }, scan.snapshotId)).toBeNull();
    expect(restored(null, scan.snapshotId)).toBeNull();
  });

  it.each(["uv_short", `uv_${"A".repeat(24)}`, `uv_${"g".repeat(24)}`, `xx_${"0".repeat(24)}`])(
    "is not made with the unit version %s, which its columns cannot hold",
    (unitVersionId) => {
      const units = scan.units.map((unit, row) => (row === 5 ? { ...unit, unitVersionId } : unit));
      expect(KeptScanIndex.of({ ...scan, units })).toBeNull();
    },
  );

  it("does not take a source the scan did not hold", () => {
    const added = source("src/added.ts", "added");
    expect(
      KeptScanIndex.of(scan)!.replacing([{ source: added, units: unitsOf(added) }]),
    ).toBeNull();
  });
});

describe("ids of scheme 1", () => {
  // What the code before scheme 2 gave this scan.
  const legacySnapshotId = "ksnap_666cb3ae0bbf6e5952d99f88";
  const legacyPublicationId = "ksnap_9bb6785a88d6b5b0619131e5";

  it("still name the scan they were made from, and no other", () => {
    expect(namesScan(legacySnapshotId, scan)).toBe(true);
    expect(namesScan(scan.snapshotId, scan)).toBe(true);
    expect(namesScan(legacySnapshotId, editedScan)).toBe(false);
    expect(namesScan(scan.snapshotId, editedScan)).toBe(false);
  });

  it("still name the publication, from a scan and from a kept index", () => {
    expect(legacyPublicationSnapshotId(scan)).toBe(legacyPublicationId);
    expect(KeptScanIndex.of(scan)!.legacyPublicationSnapshotId()).toBe(legacyPublicationId);
    expect(legacyPublicationSnapshotId(editedScan)).not.toBe(legacyPublicationId);
  });
});
