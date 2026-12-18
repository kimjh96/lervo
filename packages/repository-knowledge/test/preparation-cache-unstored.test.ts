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
  writePreparationCaches,
} from "../src/preparation-cache-file.js";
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
    expect((await writePreparationCache(path, "concept-sidecars", {}))?.code).not.toBe(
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
    await expect(writePreparationCache(path, "concept-sidecars", {})).resolves.toEqual({
      cache: "concept-sidecars",
      code: "preparation_cache_directory_unsafe",
    });
  });

  it("keeps every unstored projection in write order and skips one that was not computed", async () => {
    const path = await root();
    reported.byteLength = BOUND;
    expect(
      await writePreparationCaches(path, [
        ["source-units", { first: true }],
        ["concept-sidecars", undefined],
        ["ranker", { last: true }],
      ]),
    ).toEqual([
      expect.objectContaining({ cache: "source-units", code: "preparation_cache_oversize" }),
      expect.objectContaining({ cache: "ranker", code: "preparation_cache_oversize" }),
    ]);
    reported.byteLength = undefined;
    expect(
      await writePreparationCaches(path, [
        ["source-units", { first: true }],
        ["ranker", null],
      ]),
    ).toEqual([]);
    expect(await readPreparationCache(path, "source-units")).toEqual({ first: true });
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

    reported.byteLength = BOUND;
    const oversize = (
      await RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: repository })
    ).query({ query: "amberreuse" });
    expect(oversize.hits.map((hit) => hit.path)).toContain("docs/specifications/runtime.md");
    expect(oversize.unstoredPreparationCaches.map((entry) => entry.cache)).toEqual(
      expect.arrayContaining(["file-reads", "source-units"]),
    );
    for (const entry of oversize.unstoredPreparationCaches)
      expect(entry).toEqual({
        cache: entry.cache,
        code: "preparation_cache_oversize",
        bytes: BOUND + HEADER,
        maximumBytes: BOUND,
      });

    reported.byteLength = undefined;
    const stored = (
      await RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: repository })
    ).query({ query: "amberreuse" });
    expect(stored.unstoredPreparationCaches).toEqual([]);
    expect(await readPreparationCache(repository, "source-units")).not.toBeNull();
    expect(await readPreparationCache(repository, "file-reads")).not.toBeNull();
  });
});
