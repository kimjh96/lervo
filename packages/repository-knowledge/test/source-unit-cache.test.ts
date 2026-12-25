import { mkdir, mkdtemp, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { defaultRepositoryKnowledgePolicy } from "../src/policy.js";
import { scanRepositoryKnowledge } from "../src/scanner.js";
import { SourceUnitCache } from "../src/source-unit-cache.js";
import { scanWithUnitCache, unitIdentities } from "./source-unit-cache-scan.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-unit-reuse-"));
  roots.push(root);
  await mkdir(resolve(root, "src"));
  const files = {
    "README.md": "# 문서\n😀 text\n## Details\nmore\n",
    "src/main.ts": "export function answer(): number { return 42; }\n",
    "config.json": '{"enabled":true,"nested":{"한글":1}}\n',
    "config.yaml": "enabled: true\nnested:\n  value: 1\n",
    "style.css": ":root { --color: red; }\n.item { color: var(--color); }\n",
    "trace.log": "# Sensitive heading\nprivate log bytes\n",
    ".env": "secret bytes must never be read\n",
  };
  await Promise.all(
    Object.entries(files).map(([path, content]) => writeFile(resolve(root, path), content)),
  );
  return {
    repositoryRoot: root,
    projectId: "prj_unitcache",
    policy: structuredClone(defaultRepositoryKnowledgePolicy),
    observeRevision: async () => ({
      status: "unavailable" as const,
      reason: "git_head_unavailable" as const,
    }),
  };
}

describe("exact source-unit reuse", () => {
  it("preserves complete cold and warm scans, keeps sensitive sources out, and isolates returned units", async () => {
    const input = await fixture();
    const full = unitIdentities(await scanRepositoryKnowledge(input));
    const cold = new SourceUnitCache();
    expect(unitIdentities(await scanWithUnitCache(input, cold))).toEqual(full);
    const snapshot = JSON.parse(JSON.stringify(cold.snapshot()));
    cold.release();
    expect(cold.statistics.recomputedSources).toBe(5);
    expect(JSON.stringify(snapshot)).not.toContain("Sensitive heading");
    expect(JSON.stringify(snapshot)).not.toContain("secret bytes");
    const warm = new SourceUnitCache(snapshot);
    const result = await scanWithUnitCache(input, warm);
    expect(unitIdentities(result)).toEqual(full);
    expect(warm.statistics.recomputedSources).toBe(0);
    expect(warm.statistics.reusedSources).toBe(5);
    expect(warm.snapshot()).toBeNull();
    const relaxed = new SourceUnitCache(snapshot);
    expect(
      unitIdentities(
        await scanWithUnitCache({ ...input, sourceUnitFailureMode: "file_only" }, relaxed),
      ),
    ).toEqual(full);
    expect(relaxed.statistics.recomputedSources).toBe(0);
    result.units[0]!.unitVersionId = "mutated result";
    expect(unitIdentities(await scanWithUnitCache(input, warm))).toEqual(full);
  });

  it("keeps and serves only what a query reads of each unit", async () => {
    const input = await fixture();
    const full = await scanRepositoryKnowledge(input);
    const cold = new SourceUnitCache();
    await scanWithUnitCache(input, cold);
    const snapshot = JSON.parse(JSON.stringify(cold.snapshot()));
    // A section title, a symbol locator, and a key path are details a query never reads.
    for (const detail of ["Details", "answer", "nested"])
      expect(JSON.stringify(snapshot.entries)).not.toContain(detail);
    for (const [, units] of snapshot.entries as [string, unknown[][]][])
      for (const unit of units) expect(unit).toHaveLength(3);
    const warm = new SourceUnitCache(snapshot);
    const served = await scanWithUnitCache(input, warm);
    // Only the sensitive trace.log, which the cache never serves, is extracted whole again.
    expect(served.units.filter((unit) => Object.keys(unit).length === 4)).toHaveLength(
      warm.statistics.reusedUnits,
    );
    expect(warm.statistics).toMatchObject({ reusedSources: 5, recomputedSources: 0 });
    expect(unitIdentities(served).units).toEqual(unitIdentities(full).units);
    expect(served.snapshotId).toBe(full.snapshotId);
    expect(served.contentSnapshotId).toBe(full.contentSnapshotId);
  });

  it("recomputes exactly one same-size edited source despite restored timestamps", async () => {
    const input = await fixture();
    const cold = new SourceUnitCache();
    await scanWithUnitCache(input, cold);
    const path = resolve(input.repositoryRoot, "src/main.ts");
    const before = await stat(path);
    await writeFile(path, "export function answer(): number { return 43; }\n");
    await utimes(path, before.atime, before.mtime);
    const warm = new SourceUnitCache(cold.snapshot());
    expect(unitIdentities(await scanWithUnitCache(input, warm))).toEqual(
      unitIdentities(await scanRepositoryKnowledge(input)),
    );
    expect(warm.statistics).toMatchObject({ recomputedSources: 1, reusedSources: 4 });
  });

  it("prunes deleted files and correctly handles renames, new files, and changed policy", async () => {
    const input = await fixture();
    const cold = new SourceUnitCache();
    await scanWithUnitCache(input, cold);
    await rm(resolve(input.repositoryRoot, "config.yaml"));
    await rename(
      resolve(input.repositoryRoot, "README.md"),
      resolve(input.repositoryRoot, "renamed.md"),
    );
    await writeFile(resolve(input.repositoryRoot, "new.md"), "# New\n");
    const warm = new SourceUnitCache(cold.snapshot());
    expect(unitIdentities(await scanWithUnitCache(input, warm))).toEqual(
      unitIdentities(await scanRepositoryKnowledge(input)),
    );
    expect(warm.statistics).toMatchObject({ recomputedSources: 2, reusedSources: 3 });
    expect(warm.snapshot()!.entries).toHaveLength(5);
    input.policy.exclude.push("src/**");
    const changedPolicy = new SourceUnitCache(warm.snapshot());
    expect(unitIdentities(await scanWithUnitCache(input, changedPolicy))).toEqual(
      unitIdentities(await scanRepositoryKnowledge(input)),
    );
    expect(changedPolicy.statistics).toMatchObject({ reusedSources: 0, recomputedSources: 4 });
    expect(changedPolicy.snapshot()!.entries).toHaveLength(4);
  });

  it("rejects incompatible or malformed projections and never reuses a file-only failure in strict mode", async () => {
    const input = await fixture();
    const cold = new SourceUnitCache();
    const full = unitIdentities(await scanWithUnitCache(input, cold));
    const snapshot = cold.snapshot()!;
    for (const broken of [
      null,
      { ...snapshot, header: { ...(snapshot.header as object), binding: "old-build" } },
      { ...snapshot, header: { ...(snapshot.header as object), schemaVersion: 2 } },
      { ...snapshot, entries: [...snapshot.entries, snapshot.entries[0]!] },
      { ...snapshot, entries: [[snapshot.entries[0]![0], [["invalid"]]]] as const },
      // A whole unit as schema 2 kept it is not an identity.
      {
        ...snapshot,
        entries: [
          [
            snapshot.entries[0]![0],
            [[...(snapshot.entries[0]![1] as unknown[][])[0]!, "sha256:" + "0".repeat(64)]],
          ] as const,
        ],
      },
    ]) {
      const cache = new SourceUnitCache(broken);
      expect(unitIdentities(await scanWithUnitCache(input, cache))).toEqual(full);
      expect(cache.statistics.reusedSources).toBe(0);
    }
    await writeFile(resolve(input.repositoryRoot, "src/main.ts"), "export function { invalid");
    const relaxed = new SourceUnitCache();
    await scanWithUnitCache({ ...input, sourceUnitFailureMode: "file_only" }, relaxed);
    await expect(
      scanWithUnitCache(input, new SourceUnitCache(relaxed.snapshot())),
    ).rejects.toMatchObject({ code: "knowledge_unit_extraction_failed" });
  });
});

describe("extractions a stopped scan leaves", () => {
  it("leaves nothing to write when the attempt extracted nothing", async () => {
    const input = await fixture();
    const cold = new SourceUnitCache();
    await scanWithUnitCache(input, cold);
    const warm = new SourceUnitCache(cold.snapshot());
    await scanWithUnitCache(input, warm);
    expect(warm.statistics.recomputedSources).toBe(0);
    expect(warm.abandonedSnapshot()).toBeNull();
  });

  it("keeps every loaded extraction and adds the ones this attempt stored", async () => {
    const input = await fixture();
    const cold = new SourceUnitCache();
    await scanWithUnitCache(input, cold);
    const loaded = cold.snapshot()!;
    await rm(resolve(input.repositoryRoot, "config.yaml"));
    await writeFile(
      resolve(input.repositoryRoot, "src/main.ts"),
      "export function answer(): number { return 43; }\n",
    );
    const warm = new SourceUnitCache(loaded);
    await scanWithUnitCache(input, warm);
    expect(warm.statistics).toMatchObject({ recomputedSources: 1, reusedSources: 3 });
    const abandoned = warm.abandonedSnapshot()!;
    // A key names a source's bytes, so the old src/main.ts entry is never reused for the new ones.
    expect(abandoned.entries.map(([key]) => key).sort()).toEqual(
      [...loaded.entries.map(([key]) => key), ...warm.snapshot()!.entries.map(([key]) => key)]
        .filter((key, index, keys) => keys.indexOf(key) === index)
        .sort(),
    );
    expect(abandoned.entries).toHaveLength(6);
    expect(warm.snapshot()!.entries).toHaveLength(4);
    const next = new SourceUnitCache(abandoned);
    await scanWithUnitCache(input, next);
    expect(next.statistics).toMatchObject({ recomputedSources: 0, reusedSources: 4 });
  });
});
