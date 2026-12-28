import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { canonicalJson, sha256, stableId } from "../src/integrity.js";
import { legacyPublicationSnapshotId } from "../src/legacy-snapshot-ids.js";
import {
  repositoryKnowledgePublicationSnapshotId,
  repositorySourceCanEnterStructuralPublication,
} from "../src/publication-snapshot.js";
import { scanCompleteConfiguredRepositoryKnowledge } from "../src/index.js";
import {
  upsertRepositoryKnowledgeScanSource,
  upsertRepositoryKnowledgeScanSources,
} from "../src/scan-transforms.js";
import { currentKnowledgeProjectionOutputs } from "../src/state-projections.js";
import type { KnowledgeImpactReport, RepositoryKnowledgeScan } from "../src/types.js";

let root: string;
let scan: RepositoryKnowledgeScan;

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-scan-identities-"));
  await writeFile(resolve(root, "AGENTS.md"), "# Agent instructions\n\nCanonical policy.\n");
  await writeFile(resolve(root, "guide.md"), "# Guide\n\nFirst.\n\n## Part\n\nSecond.\n");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_scan_identities" }));
  ({ scan } = await scanCompleteConfiguredRepositoryKnowledge(root));
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** What a publication is bound to as ADR-0544 defines it, over the parsed lists. */
function definedParts(of: RepositoryKnowledgeScan) {
  const held = of.sources.filter(repositorySourceCanEnterStructuralPublication);
  const ids = new Set(held.map((source) => source.sourceId));
  return {
    sources: held.map(({ content: _content, contentRetention: _retention, ...source }) => source),
    units: of.units.filter((unit) => ids.has(unit.sourceId) && unit.unitKind === "file"),
  };
}

/** The publication identity as ADR-1042 defines it: one digest for each group of paths. */
function definedPublicationId(of: RepositoryKnowledgeScan): string {
  const { sources, units } = definedParts(of);
  const groupOf = (path: string) => sha256(path).slice("sha256:".length, "sha256:".length + 2);
  const names = [...new Set(sources.map((source) => groupOf(source.path)))].sort();
  return stableId("ksnap", {
    scheme: 2,
    groups: names.map((name) => {
      const group = sources.filter((source) => groupOf(source.path) === name);
      const ids = new Set(group.map((source) => source.sourceId));
      const versions = units
        .filter((unit) => ids.has(unit.sourceId))
        .map((unit) => unit.unitVersionId);
      return [name, sha256(canonicalJson({ sources: group, units: versions }))];
    }),
  });
}

/** The identity stored before ADR-1042: one hash over every source and unit. */
function definedLegacyPublicationId(of: RepositoryKnowledgeScan): string {
  const { sources, units } = definedParts(of);
  return stableId("ksnap", { sources, units: units.map((unit) => unit.unitVersionId) });
}

describe("the identities a scan is named by", () => {
  it("names the publication as defined, also for a source whose text was only observed", () => {
    const observed: RepositoryKnowledgeScan = {
      ...scan,
      sources: scan.sources.map((source) => {
        if (source.path !== "guide.md") return source;
        const { content: _content, ...metadata } = source;
        return { ...metadata, contentRetention: "observed_only" as const };
      }),
    };
    expect(repositoryKnowledgePublicationSnapshotId(scan)).toBe(definedPublicationId(scan));
    expect(repositoryKnowledgePublicationSnapshotId(observed)).toBe(
      repositoryKnowledgePublicationSnapshotId(scan),
    );
    expect(legacyPublicationSnapshotId(scan)).toBe(definedLegacyPublicationId(scan));
    expect(legacyPublicationSnapshotId(observed)).toBe(definedLegacyPublicationId(scan));
  });

  it("digests the unit bindings as canonical JSON", () => {
    const outputs = currentKnowledgeProjectionOutputs(scan, {} as KnowledgeImpactReport);
    const digest = sha256(
      canonicalJson(
        scan.units.map(({ sourceId, unitId, unitVersionId }) => ({
          unitVersionId,
          unitId,
          sourceId,
        })),
      ),
    );
    expect(outputs.map((output) => output.content).join("")).toContain(
      `"bindingDigest":"${digest}"`,
    );
  });

  it("gives back the same scan for a source it already holds, and a new one for other bytes", () => {
    const guide = scan.sources.find((source) => source.path === "guide.md")!;
    const same = { path: guide.path, content: guide.content! };
    expect(upsertRepositoryKnowledgeScanSource({ scan, ...same })).toBe(scan);
    expect(upsertRepositoryKnowledgeScanSources(scan, [same])).toBe(scan);

    // The same bytes under other facts are not the source it would hold.
    const partial = {
      ...scan,
      sources: scan.sources.map((source) =>
        source === guide ? { ...guide, byteCount: 1 } : source,
      ),
    };
    const replaced = upsertRepositoryKnowledgeScanSource({ scan: partial, ...same });
    expect(replaced.sources.find((source) => source.path === guide.path)).toEqual(guide);

    const longer = { path: guide.path, content: `${guide.content}\nThird.\n` };
    // As many bytes as before, so only the content hash tells the two texts apart.
    const asLong = { path: guide.path, content: guide.content!.replace("First.", "Third.") };
    expect(Buffer.byteLength(asLong.content)).toBe(guide.byteCount);
    expect(asLong.content).not.toBe(guide.content);
    for (const [changed, other] of [longer, asLong].flatMap(
      (edit) =>
        [
          [upsertRepositoryKnowledgeScanSource({ scan, ...edit }), edit],
          [upsertRepositoryKnowledgeScanSources(scan, [same, edit]), edit],
        ] as const,
    )) {
      expect(changed.snapshotId).not.toBe(scan.snapshotId);
      expect(changed.sources.find((source) => source.path === guide.path)?.content).toBe(
        other.content,
      );
      expect(repositoryKnowledgePublicationSnapshotId(changed)).toBe(definedPublicationId(changed));
    }
  });
});
