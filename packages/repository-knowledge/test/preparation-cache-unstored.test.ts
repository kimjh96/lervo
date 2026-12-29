import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import { applyKnowledgeMigrationPlan, createKnowledgeMigrationPlan } from "../src/index.js";
import {
  preparationCachePath,
  readPreparationCache,
  writePreparationCache,
} from "../src/preparation-cache-file.js";
import { PreparationCacheStore } from "../src/preparation-cache-shards.js";
import { RepositoryKnowledgeQueryIndex } from "../src/query.js";

// Reports the serialized size a large repository would reach without building 128MiB in memory.
const reported = vi.hoisted(() => ({ byteLength: undefined as number | undefined }));
vi.mock("node:v8", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:v8")>();
  return {
    ...actual,
    serialize: (value: unknown) => {
      const payload = actual.serialize(value);
      if (reported.byteLength !== undefined)
        Object.defineProperty(payload, "byteLength", { value: reported.byteLength });
      return payload;
    },
  };
});

const BOUND = 128 * 1024 * 1024;
const HEADER = 72;

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  reported.byteLength = undefined;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function root(prefix = "lervo-unstored-cache-") {
  const path = await mkdtemp(resolve(tmpdir(), prefix));
  roots.push(path);
  return path;
}

describe("a preparation cache that is not stored", () => {
  it("admits a snapshot at the bound and reports one byte over it with its size; the bound stays", async () => {
    const path = await root();
    await expect(writePreparationCache(path, "source-units", { stored: true })).resolves.toBeNull();
    // A reported size the payload does not have cannot be written, so the bound is checked by code.
    reported.byteLength = BOUND - HEADER;
    expect((await writePreparationCache(path, "corpus-witness", {}))?.code).not.toBe(
      "preparation_cache_oversize",
    );

    reported.byteLength = BOUND - HEADER + 1;
    await expect(writePreparationCache(path, "ranker", { over: "bound" })).resolves.toEqual({
      cache: "ranker",
      code: "preparation_cache_oversize",
      bytes: BOUND + 1,
      maximumBytes: BOUND,
    });
    const directory = dirname(resolve(path, preparationCachePath("ranker")));
    expect((await readdir(directory)).sort()).toEqual(["source-units.cache"]);
    expect(await readPreparationCache(path, "source-units")).toEqual({ stored: true });
  });

  it("reports an unsafe directory and a failed write by their own codes", async () => {
    const path = await root();
    const occupied = resolve(path, preparationCachePath("ranker"));
    await mkdir(resolve(occupied, "entry"), { recursive: true });
    const failed = await writePreparationCache(path, "ranker", {});
    expect(failed).toMatchObject({ cache: "ranker", code: "preparation_cache_write_failed" });
    expect(["EISDIR", "ENOTEMPTY", "EEXIST"]).toContain(
      (failed as { reason?: string } | null)?.reason,
    );
    await rm(resolve(path, ".lervo"), { recursive: true });
    await mkdir(resolve(path, ".lervo"));
    await writeFile(resolve(path, ".lervo/state"), "not a directory");
    await expect(writePreparationCache(path, "corpus-witness", {})).resolves.toEqual({
      cache: "corpus-witness",
      code: "preparation_cache_directory_unsafe",
    });
  });

  it("keeps every unstored projection in write order and skips one that was not computed", async () => {
    const path = await root();
    const store = new PreparationCacheStore(path, Date.now);
    const first = { header: { first: true }, entries: [["a", 1]] as [string, unknown][] };
    reported.byteLength = BOUND;
    expect(
      await store.write([
        ["source-units", first],
        ["corpus", undefined],
        ["ranker", { header: { last: true }, entries: [] }],
      ]),
    ).toEqual([
      expect.objectContaining({ cache: "source-units", code: "preparation_cache_oversize" }),
      expect.objectContaining({ cache: "ranker", code: "preparation_cache_oversize" }),
    ]);
    reported.byteLength = undefined;
    expect(
      await store.write([
        ["source-units", first],
        ["ranker", null],
      ]),
    ).toEqual([]);
    expect(await new PreparationCacheStore(path, Date.now).read("source-units")).toEqual(first);
  });

  it("names every oversize projection in the query result and none once they are stored", async () => {
    const repository = await root("lervo-unstored-query-");
    await applyInitPlan(await createInitPlan({ root: repository, projectId: "prj_unstoredcache" }));
    await mkdir(resolve(repository, "docs/specifications"), { recursive: true });
    await writeFile(resolve(repository, "README.md"), "# Repository\n");
    await writeFile(
      resolve(repository, "docs/specifications/runtime.md"),
      "# Amberreuse\n\nKeep amberreuse observable.\n",
    );
    await applyKnowledgeMigrationPlan(
      await createKnowledgeMigrationPlan({ repositoryRoot: repository }),
      new Date(),
      () => undefined,
    );

    // Every file was written before this moment, so at it each one is inside the racy window. The
    // query reads this moment, however long the machine takes to reach it.
    const written = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: written });
    reported.byteLength = BOUND;
    const oversize = (
      await RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: repository })
    ).query({ query: "amberreuse" });
    expect(oversize.hits.map((hit) => hit.path)).toContain("docs/specifications/runtime.md");
    expect(oversize.unstoredPreparationCaches.map((entry) => entry.cache)).toEqual(
      expect.arrayContaining(["file-reads", "source-units"]),
    );
    // Every stored file reports the bound, so the size counts the manifest and each shard. The
    // fixture's files are inside the racy window, so file readings keep only their manifest.
    const files = new Map<string, number>();
    for (const entry of oversize.unstoredPreparationCaches) {
      expect(entry).toEqual({
        cache: entry.cache,
        code: "preparation_cache_oversize",
        bytes: expect.any(Number),
        maximumBytes: BOUND,
      });
      files.set(entry.cache, (entry as { bytes: number }).bytes / (BOUND + HEADER));
    }
    expect(files.get("file-reads")).toBe(1);
    expect(Number.isInteger(files.get("source-units")) && files.get("source-units")! >= 2).toBe(
      true,
    );

    vi.useRealTimers();
    reported.byteLength = undefined;
    const stored = (
      await RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: repository })
    ).query({ query: "amberreuse" });
    expect(stored.unstoredPreparationCaches).toEqual([]);
    expect(await readPreparationCache(repository, "source-units")).not.toBeNull();
    expect(await readPreparationCache(repository, "file-reads")).not.toBeNull();
  });
});
