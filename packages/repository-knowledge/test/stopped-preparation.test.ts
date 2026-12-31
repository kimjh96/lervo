import { writeFileSync } from "node:fs";
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as documentDrift from "../src/document-drift-lint.js";
import * as impact from "../src/impact.js";
import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  lintRepositoryKnowledge,
  readStoppedPreparationRecords,
  RepositoryKnowledgeQueryIndex,
  scanConfiguredKeepingFiles,
  snapshotConfiguredKeepingFiles,
} from "../src/index.js";
import { preparationCachePath } from "../src/preparation-cache-file.js";
import { PreparationCacheStore } from "../src/preparation-cache-shards.js";
import * as sourceUnits from "../src/repository-source-units.js";
import * as fileSource from "../src/scanner-file-source.js";
import { settlingStoppedPreparation } from "../src/stopped-preparation.js";
import type { PreparationCacheName } from "../src/types.js";
import { recordMove, write } from "./followed-scan-fixture.js";

// ADR-0838 item 4: a stopped preparation has no result, so what it could not store is recorded.

/** Beside the caches' own folder, `indexes`. */
const STOPPED_PREPARATION_DIRECTORY = ".lervo/state/knowledge/stopped-preparation";

const PROJECT = "prj_stoppedpreparation";
/** A document that a move is recorded for: a scan that finds it new reads the whole repository. */
const MOVED = "docs/moved.md";

const roots: string[] = [];
const refusing = new Set<string>();
afterEach(async () => {
  await accept();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A registered repository with ten code files, seen past the files' racy window. */
async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-stopped-preparation-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: PROJECT }));
  await mkdir(resolve(root, "src"));
  await writeFile(resolve(root, "README.md"), "# Repository\n\nUmberstop readiness.\n");
  for (const path of CODE) await writeFile(resolve(root, path), "export const umberstop = 1;\n");
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root }),
    new Date(),
    () => undefined,
  );
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
  return root;
}
const CODE = Array.from({ length: 10 }, (_, index) => `src/file-${index}.ts`);

/** Puts a folder that holds something in the place of a cache's file, so its write fails. */
async function block(root: string, cache: PreparationCacheName) {
  const path = resolve(root, preparationCachePath(cache));
  await rm(path, { force: true });
  await mkdir(resolve(path, "entry"), { recursive: true });
}

const unblock = (root: string, cache: PreparationCacheName) =>
  rm(resolve(root, preparationCachePath(cache)), { recursive: true });

/** Makes a folder refuse new files, as one without the right to write does. */
async function refuse(folder: string) {
  refusing.add(folder);
  await chmod(folder, 0o500);
}

/** Lets every folder that refused take files again. */
async function accept() {
  for (const folder of refusing) await chmod(folder, 0o700);
  refusing.clear();
}

/** Edits every code file, seen past the files' racy window. */
async function editCode(root: string, name: string) {
  for (const path of CODE) await appendFile(resolve(root, path), `export const ${name} = 2;\n`);
  vi.setSystemTime(Date.now() + 60_000);
}

/** Moves the clock on, so what is tried next is a later try. */
const later = () => vi.setSystemTime(Date.now() + 1_000);

const complete = (root: string) => RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root });

/** Stops a query as a deadline does while it reads its third file. */
async function stopWhileReading(root: string) {
  const controller = new AbortController();
  const read = fileSource.readRepositoryFile;
  let count = 0;
  const reads = vi.spyOn(fileSource, "readRepositoryFile").mockImplementation(async (...args) => {
    count += 1;
    if (count === 3) controller.abort();
    return read(...args);
  });
  await expect(
    RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root, signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  reads.mockRestore();
}

/** Stops a query as a deadline does once its scan has ended. */
async function stopAfterScan(root: string) {
  const controller = new AbortController();
  const analyze = impact.analyzeRepositoryKnowledgeImpact;
  const stage = vi
    .spyOn(impact, "analyzeRepositoryKnowledgeImpact")
    .mockImplementation(async (...args) => {
      controller.abort();
      return analyze(...args);
    });
  await expect(
    RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root, signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  stage.mockRestore();
}

/** A query held once its scan or patch has ended; releasing it lets it complete. */
async function heldAfterScan(root: string) {
  const analyze = impact.analyzeRepositoryKnowledgeImpact;
  let reach = () => {};
  const reached = new Promise<void>((resolved) => (reach = resolved));
  let open = () => {};
  let fail = (_error: Error) => {};
  const gate = new Promise<void>((resolved, rejected) => {
    open = resolved;
    fail = rejected;
  });
  const stage = vi
    .spyOn(impact, "analyzeRepositoryKnowledgeImpact")
    .mockImplementationOnce(async (...args) => {
      reach();
      await gate;
      return analyze(...args);
    });
  const held = complete(root);
  await Promise.race([reached, held]);
  return {
    stop: () => {
      fail(new Error("the query stopped"));
      return held.finally(() => stage.mockRestore());
    },
    release: async () => {
      open();
      const index = await held;
      stage.mockRestore();
      return index;
    },
  };
}

/** Fails a lint once its scan has ended. */
async function failLint(root: string) {
  const drift = vi
    .spyOn(documentDrift, "lintDocumentDrift")
    .mockRejectedValueOnce(new Error("the lint stopped"));
  await expect(lintRepositoryKnowledge(root, { preparationCache: "reuse" })).rejects.toThrow(
    "the lint stopped",
  );
  drift.mockRestore();
}

/** Each recorded cache with its code. */
async function recorded(root: string) {
  const { records, unread } = await readStoppedPreparationRecords(root);
  expect(unread).toEqual([]);
  return records.map(({ unstored }) => [unstored.cache, unstored.code]);
}

const FAILED = "preparation_cache_write_failed";

describe("what a stopped preparation could not store", () => {
  it("is recorded when a patch was stopped, until a query that completes stores the cache", async () => {
    const root = await repository();
    await complete(root);
    for (const path of CODE) await appendFile(resolve(root, path), "export const more = 2;\n");
    vi.setSystemTime(Date.now() + 60_000);
    await block(root, "patch-readings");
    await stopWhileReading(root);
    const { records } = await readStoppedPreparationRecords(root);
    expect(records).toEqual([
      {
        at: new Date().toISOString(),
        unstored: {
          cache: "patch-readings",
          code: FAILED,
          reason: expect.stringMatching(/^(?:EISDIR|ENOTEMPTY|EEXIST)$/u) as string,
        },
      },
    ]);
    await unblock(root, "patch-readings");
    later();
    await complete(root);
    expect(await recorded(root)).toEqual([]);
  });

  it("is recorded when a scan was stopped, and stays while each query only stops", async () => {
    const root = await repository();
    await block(root, "file-reads");
    await stopWhileReading(root);
    expect(await recorded(root)).toEqual([["file-reads", FAILED]]);
    later();
    await stopWhileReading(root);
    expect(await recorded(root)).toEqual([["file-reads", FAILED]]);
    expect(await readdir(resolve(root, STOPPED_PREPARATION_DIRECTORY))).toEqual([
      `file-reads.${Date.now()}.json`,
    ]);
  });

  it("is recorded when a stage after the scan was stopped, and only for the cache that failed", async () => {
    const root = await repository();
    await block(root, "source-units");
    await stopAfterScan(root);
    expect(await recorded(root)).toEqual([["source-units", FAILED]]);
  });

  it("is forgotten by a stopped query that stores the cache, beside one that still fails", async () => {
    const root = await repository();
    await block(root, "file-reads");
    await block(root, "source-units");
    await stopAfterScan(root);
    expect(await recorded(root)).toEqual([
      ["file-reads", FAILED],
      ["source-units", FAILED],
    ]);
    await unblock(root, "file-reads");
    later();
    await stopAfterScan(root);
    expect(await recorded(root)).toEqual([["source-units", FAILED]]);
  });

  it("is recorded outside the folder of the caches, which may be what is broken", async () => {
    const root = await repository();
    const caches = dirname(resolve(root, preparationCachePath("file-reads")));
    await rm(dirname(caches), { recursive: true, force: true });
    await mkdir(dirname(dirname(caches)), { recursive: true });
    await writeFile(dirname(caches), "not a folder");
    await stopAfterScan(root);
    expect(await recorded(root)).toEqual([
      ["file-reads", "preparation_cache_directory_unsafe"],
      ["source-units", "preparation_cache_directory_unsafe"],
    ]);
  });

  it("stays when a query completes from the kept corpus and never tries the cache", async () => {
    const root = await repository();
    await complete(root);
    await appendFile(resolve(root, "src/file-0.ts"), "export const more = 2;\n");
    vi.setSystemTime(Date.now() + 60_000);
    await block(root, "file-reads");
    await failLint(root);
    expect(await recorded(root)).toEqual([["file-reads", FAILED]]);
    await complete(root);
    expect(await recorded(root)).toEqual([["file-reads", FAILED]]);
  });

  it("is forgotten by a query that finds the cache empty and can store it again", async () => {
    const root = await repository();
    await complete(root);
    await editCode(root, "more");
    await stopWhileReading(root);
    later();
    // This one empties what the stopped patch left, so the cache is there and holds nothing.
    await complete(root);
    await editCode(root, "again");
    await refuse(dirname(resolve(root, preparationCachePath("patch-readings"))));
    await stopWhileReading(root);
    await accept();
    expect(await recorded(root)).toEqual([["patch-readings", FAILED]]);
    later();
    await complete(root);
    expect(await recorded(root)).toEqual([]);
  });

  it.each([
    ["a lint", (root: string) => lintRepositoryKnowledge(root, { preparationCache: "reuse" })],
    ["an inspection", (root: string) => scanConfiguredKeepingFiles(root)],
  ] as const)(
    "is forgotten by %s after the edit it could not keep was taken back",
    async (_name, prepare) => {
      // After an edit each follows the scan it kept, and leaves the caches of a full scan alone.
      const caches = ["document-facts", "kept-scan"] as const;
      const run = async (root: string) => (await prepare(root)).unstoredPreparationCaches ?? [];
      const root = await repository();
      await run(root);
      const before = await readFile(resolve(root, "README.md"), "utf8");
      await appendFile(resolve(root, "README.md"), "\nMore words.\n");
      vi.setSystemTime(Date.now() + 60_000);
      const shards = caches.map((cache) =>
        resolve(root, preparationCachePath(cache).replace(/\.cache$/u, ".shards")),
      );
      for (const folder of shards) await refuse(folder);
      await run(root);
      const failed = caches.map((cache) => [cache, FAILED]);
      expect((await recorded(root)).sort()).toEqual(failed);
      // Taken back while the folders still refuse a write: it is tried, named, and recorded anew.
      await writeFile(resolve(root, "README.md"), before);
      vi.setSystemTime(Date.now() + 60_000);
      const last = new Date().toISOString();
      expect((await run(root)).map(({ cache }) => cache).sort()).toEqual(
        failed.map(([cache]) => cache),
      );
      const { records } = await readStoppedPreparationRecords(root);
      expect(new Set(records.map(({ at }) => at))).toEqual(new Set([last]));
      await accept();
      later();
      expect(await run(root)).toEqual([]);
      expect(await recorded(root)).toEqual([]);
    },
  );

  it("is forgotten by a lint that stores the cache after the clock was set back", async () => {
    const root = await repository();
    const lint = () => lintRepositoryKnowledge(root, { preparationCache: "reuse" });
    await lint();
    const now = Date.now();
    const manifest = resolve(root, preparationCachePath("kept-scan"));
    const shards = manifest.replace(/\.cache$/u, ".shards");
    await appendFile(resolve(root, "README.md"), "\nMore words.\n");
    vi.setSystemTime(now + 86_400_000);
    await refuse(shards);
    await lint();
    expect(await recorded(root)).toEqual([["kept-scan", FAILED]]);
    vi.setSystemTime(now + 60_000);
    // While the cause is there, the failure that is recorded is the one of this clock.
    await lint();
    const { records } = await readStoppedPreparationRecords(root);
    expect(records.map(({ at }) => Date.parse(at))).toEqual([now + 60_000]);
    await accept();
    later();
    await lint();
    expect(await recorded(root)).toEqual([]);
    const { ino } = await stat(manifest);
    later();
    await lint();
    expect((await stat(manifest)).ino).toBe(ino);
  });

  it("stays when a scan stops before it learns whether what is stored is enough", async () => {
    const root = await repository();
    await recordMove(root, PROJECT, "docs/before.md", MOVED);
    await scanConfiguredKeepingFiles(root);
    // Only a full scan reads this cache.
    await write(root, MOVED, "# Moved\n");
    vi.setSystemTime(Date.now() + 60_000);
    await refuse(resolve(root, preparationCachePath("file-reads").replace(/cache$/u, "shards")));
    await scanConfiguredKeepingFiles(root);
    await accept();
    expect(await recorded(root)).toEqual([["file-reads", FAILED]]);
    later();
    const reads = vi
      .spyOn(fileSource, "readRepositoryFile")
      .mockRejectedValue(new Error("the scan stopped"));
    await expect(scanConfiguredKeepingFiles(root)).rejects.toThrow("the scan stopped");
    reads.mockRestore();
    expect(await recorded(root)).toEqual([["file-reads", FAILED]]);
  });

  it("is forgotten by an inspection that follows a kept scan and adds nothing to the cache", async () => {
    const root = await repository();
    await recordMove(root, PROJECT, "docs/before.md", MOVED);
    await scanConfiguredKeepingFiles(root);
    await write(root, MOVED, "# Moved\n");
    vi.setSystemTime(Date.now() + 60_000);
    await refuse(resolve(root, preparationCachePath("file-reads").replace(/cache$/u, "shards")));
    await scanConfiguredKeepingFiles(root);
    expect(await recorded(root)).toEqual([["file-reads", FAILED]]);
    // Without the file, the repository is the one that the kept scan names.
    await rm(resolve(root, MOVED));
    const { unstoredPreparationCaches } = await scanConfiguredKeepingFiles(root);
    expect(unstoredPreparationCaches.map(({ cache }) => cache)).toEqual(["file-reads"]);
    await accept();
    later();
    await scanConfiguredKeepingFiles(root);
    expect(await recorded(root)).toEqual([]);
  });

  it("is recorded anew by a query that began before the stop and fails to store the cache after it", async () => {
    const root = await repository();
    await complete(root);
    for (const path of CODE) await appendFile(resolve(root, path), "export const more = 2;\n");
    vi.setSystemTime(Date.now() + 60_000);
    const long = await heldAfterScan(root);
    await block(root, "patch-readings");
    await stopWhileReading(root);
    expect(await recorded(root)).toEqual([["patch-readings", FAILED]]);
    later();
    const last = new Date().toISOString();
    const result = (await long.release()).query({ query: "umberstop" });
    expect(result.unstoredPreparationCaches).toEqual([
      expect.objectContaining({ cache: "patch-readings", code: FAILED }),
    ]);
    const { records } = await readStoppedPreparationRecords(root);
    expect(records.map(({ at, unstored }) => [at, unstored.cache])).toEqual([
      [last, "patch-readings"],
    ]);
  });

  it("stays when a query that stored the cache before the stop ends after it", async () => {
    const root = await repository();
    const long = await heldAfterScan(root);
    later();
    await block(root, "file-reads");
    await failLint(root);
    expect(await recorded(root)).toEqual([["file-reads", FAILED]]);
    const result = (await long.release()).query({ query: "umberstop" });
    expect(result.unstoredPreparationCaches).toEqual([]);
    expect(await recorded(root)).toEqual([["file-reads", FAILED]]);
  });

  it("stays when a query that stored the cache before the stop is stopped after it", async () => {
    const root = await repository();
    const long = await heldAfterScan(root);
    later();
    await block(root, "file-reads");
    await failLint(root);
    await expect(long.stop()).rejects.toThrow("the query stopped");
    expect(await recorded(root)).toEqual([["file-reads", FAILED]]);
  });

  it("stays when a query that failed before it is stopped after it, and another ends then", async () => {
    const root = await repository();
    await block(root, "file-reads");
    const first = await heldAfterScan(root);
    later();
    await unblock(root, "file-reads");
    const second = await heldAfterScan(root);
    later();
    await block(root, "file-reads");
    await failLint(root);
    const last = new Date().toISOString();
    await expect(first.stop()).rejects.toThrow("the query stopped");
    const { records } = await readStoppedPreparationRecords(root);
    expect(records.map(({ at, unstored }) => [at, unstored.cache])).toEqual([[last, "file-reads"]]);
    await second.release();
    expect((await readStoppedPreparationRecords(root)).records).toEqual(records);
  });

  it("is recorded by a lint, which forgets only the caches a lint tries", async () => {
    const root = await repository();
    await complete(root);
    for (const path of CODE) await appendFile(resolve(root, path), "export const more = 2;\n");
    vi.setSystemTime(Date.now() + 60_000);
    await block(root, "patch-readings");
    await stopWhileReading(root);
    await block(root, "file-reads");
    await block(root, "document-facts");
    await failLint(root);
    expect(await recorded(root)).toEqual([
      ["document-facts", FAILED],
      ["file-reads", FAILED],
      ["patch-readings", FAILED],
    ]);
    later();
    const lint = await lintRepositoryKnowledge(root, { preparationCache: "reuse" });
    expect(lint.unstoredPreparationCaches).toEqual([
      expect.objectContaining({ cache: "file-reads", code: FAILED }),
      expect.objectContaining({ cache: "document-facts", code: FAILED }),
    ]);
    expect(await recorded(root)).toEqual([
      ["document-facts", FAILED],
      ["file-reads", FAILED],
      ["patch-readings", FAILED],
    ]);
    later();
    await unblock(root, "file-reads");
    await unblock(root, "document-facts");
    await lintRepositoryKnowledge(root, { preparationCache: "reuse" });
    expect(await recorded(root)).toEqual([["patch-readings", FAILED]]);
  });

  it("is recorded by an inspection's scan that fails, until one that completes stores the cache", async () => {
    const root = await repository();
    await block(root, "file-reads");
    // A file is read before its units are extracted, so there is a reading to store.
    const extraction = vi
      .spyOn(sourceUnits, "extractUnitsWithOutcome")
      .mockImplementationOnce(() => {
        throw new Error("the scan stopped");
      });
    await expect(scanConfiguredKeepingFiles(root)).rejects.toThrow("the scan stopped");
    extraction.mockRestore();
    expect(await recorded(root)).toEqual([["file-reads", FAILED]]);
    await unblock(root, "file-reads");
    later();
    expect((await scanConfiguredKeepingFiles(root)).unstoredPreparationCaches).toEqual([]);
    expect(await recorded(root)).toEqual([]);
  });

  it.each<[string, (root: string) => Promise<{ cache: string }[]>]>([
    [
      "query",
      async (root) =>
        (await complete(root)).query({ query: "umberstop" }).unstoredPreparationCaches,
    ],
    [
      "lint",
      async (root) =>
        (await lintRepositoryKnowledge(root, { preparationCache: "reuse" }))
          .unstoredPreparationCaches ?? [],
    ],
    [
      "inspection's scan",
      async (root) => (await scanConfiguredKeepingFiles(root)).unstoredPreparationCaches,
    ],
  ])(
    "is recorded by a completed %s too, until a later try stores the cache",
    async (_name, run) => {
      const root = await repository();
      await block(root, "file-reads");
      await snapshotConfiguredKeepingFiles(root);
      later();
      const last = new Date().toISOString();
      expect((await run(root)).map(({ cache }) => cache)).toEqual(["file-reads"]);
      const { records } = await readStoppedPreparationRecords(root);
      expect(records.map(({ at, unstored }) => [at, unstored.cache])).toEqual([
        [last, "file-reads"],
      ]);
      later();
      await unblock(root, "file-reads");
      await snapshotConfiguredKeepingFiles(root);
      expect(await recorded(root)).toEqual([]);
    },
  );

  it("is recorded when a query is stopped while it stores its caches", async () => {
    const root = await repository();
    await block(root, "file-reads");
    const controller = new AbortController();
    const write = PreparationCacheStore.prototype.write;
    const writes = vi
      .spyOn(PreparationCacheStore.prototype, "write")
      .mockImplementation(async function (this: PreparationCacheStore, projections) {
        if (projections.some(([cache]) => cache === "corpus-witness")) controller.abort();
        return write.call(this, projections);
      });
    await expect(
      RepositoryKnowledgeQueryIndex.prepare({
        repositoryRoot: root,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    writes.mockRestore();
    expect(await recorded(root)).toEqual([["file-reads", FAILED]]);
  });

  it("is recorded by a snapshot ID's scan that completes, which names it to nobody", async () => {
    const root = await repository();
    await block(root, "file-reads");
    const { snapshotId } = await snapshotConfiguredKeepingFiles(root);
    expect(await recorded(root)).toEqual([["file-reads", FAILED]]);
    later();
    await unblock(root, "file-reads");
    expect(await snapshotConfiguredKeepingFiles(root)).toMatchObject({ snapshotId });
    expect(await recorded(root)).toEqual([]);
  });

  it("is recorded by a snapshot ID's scan that fails", async () => {
    const root = await repository();
    await block(root, "file-reads");
    const extraction = vi.spyOn(sourceUnits, "extractUnitsWithOutcome").mockImplementation(() => {
      throw new Error("the extraction stopped");
    });
    await expect(snapshotConfiguredKeepingFiles(root)).rejects.toThrow("the extraction stopped");
    extraction.mockRestore();
    expect(await recorded(root)).toEqual([["file-reads", FAILED]]);
  });

  it("is named in a process warning when the record cannot be written, and the stop stays", async () => {
    const root = await repository();
    const folder = resolve(root, STOPPED_PREPARATION_DIRECTORY);
    await mkdir(dirname(folder), { recursive: true });
    await writeFile(folder, "not a folder");
    await block(root, "file-reads");
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    await stopWhileReading(root);
    expect(warning.mock.calls).toEqual([
      [
        expect.stringMatching(/file-reads .*preparation_cache_write_failed/u),
        { type: "LervoPreparationWarning", code: "preparation_cache_directory_unsafe" },
      ],
    ]);
  });

  it("is named in a process warning when its record cannot be removed", async () => {
    const root = await repository();
    await block(root, "file-reads");
    await stopWhileReading(root);
    await unblock(root, "file-reads");
    const file = `file-reads.${Date.now()}.json`;
    await rm(resolve(root, STOPPED_PREPARATION_DIRECTORY, file));
    await mkdir(resolve(root, STOPPED_PREPARATION_DIRECTORY, file));
    later();
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    await complete(root);
    expect(warning.mock.calls).toEqual([
      [
        expect.stringContaining(`could not remove ${STOPPED_PREPARATION_DIRECTORY}/${file}`),
        { type: "LervoPreparationWarning", code: FAILED },
      ],
    ]);
  });

  it("writes and removes nothing through a linked folder", async () => {
    const root = await repository();
    const outside = await mkdtemp(resolve(tmpdir(), "lervo-stopped-outside-"));
    roots.push(outside);
    await writeFile(resolve(outside, "file-reads.1.json"), "{}");
    const folder = resolve(root, STOPPED_PREPARATION_DIRECTORY);
    await mkdir(dirname(folder), { recursive: true });
    await symlink(outside, folder);
    await complete(root);
    await block(root, "source-units");
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    await failLint(root);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(await readdir(outside)).toEqual(["file-reads.1.json"]);
  });
});

describe("the records of stopped preparations", () => {
  it("are none where no preparation was stopped", async () => {
    const root = await repository();
    expect(await readStoppedPreparationRecords(root)).toEqual({ records: [], unread: [] });
  });

  it("are the last one of each cache, however many were left", async () => {
    const root = await repository();
    const folder = resolve(root, STOPPED_PREPARATION_DIRECTORY);
    await mkdir(folder, { recursive: true });
    for (const [at, reason] of [
      [9, "EIO"],
      [10, "ENOSPC"],
    ] as const)
      await writeFile(
        resolve(folder, `corpus.${at}.json`),
        JSON.stringify({ schemaVersion: 1, unstored: { cache: "corpus", code: FAILED, reason } }),
      );
    expect(await readStoppedPreparationRecords(root)).toEqual({
      records: [
        {
          at: new Date(10).toISOString(),
          unstored: { cache: "corpus", code: FAILED, reason: "ENOSPC" },
        },
      ],
      unread: [],
    });
  });

  it("keep the last failure whichever of two overlapping preparations settles first", async () => {
    const root = await repository();
    const FAILURE = { cache: "ranker", code: FAILED, reason: "ENOSPC" } as const;
    const settle = (at: number, unstored: typeof FAILURE | null, prepare: () => Promise<void>) =>
      settlingStoppedPreparation(
        {
          root,
          store: { now: Date.now, tried: () => new Map([["ranker", { at, unstored }]]) },
        },
        prepare,
      );
    const stop = () => Promise.reject(new Error("stopped"));
    for (let round = 1; round <= 200; round += 1) {
      const at = round * 10;
      await expect(settle(at, FAILURE, stop)).rejects.toThrow("stopped");
      const settled = [
        () => settle(at + 1, null, () => Promise.resolve()),
        () => expect(settle(at + 2, FAILURE, stop)).rejects.toThrow("stopped"),
      ];
      if (round % 2 === 0) settled.reverse();
      await Promise.all(settled.map((run) => run()));
      const { records } = await readStoppedPreparationRecords(root);
      expect(records.map((record) => Date.parse(record.at))).toEqual([at + 2]);
    }
  });

  it("of a time still to come go with any later try of their cache, and of no other", async () => {
    const root = await repository();
    const now = Date.now();
    const settle = (cache: PreparationCacheName, at: number, reason: string | null) =>
      settlingStoppedPreparation(
        {
          root,
          store: {
            now: () => now,
            tried: () =>
              new Map([
                [cache, { at, unstored: reason === null ? null : { cache, code: FAILED, reason } }],
              ]),
          },
        },
        () => Promise.resolve(),
      );
    const left = async () =>
      (await readStoppedPreparationRecords(root)).records.map(({ at, unstored }) => [
        unstored.cache,
        Date.parse(at) - now,
      ]);
    await settle("ranker", now + 9_000, "ENOSPC");
    await settle("corpus", now, null);
    expect(await left()).toEqual([["ranker", 9_000]]);
    await settle("ranker", now - 1, "EACCES");
    expect(await left()).toEqual([["ranker", -1]]);
    await settle("ranker", now + 9_000, "ENOSPC");
    // One that ended at this very time may be a later try, so it stays.
    await settle("ranker", now, "EACCES");
    await settle("ranker", now - 1, null);
    expect(await left()).toEqual([["ranker", 0]]);
  });

  it("of a try that overlaps stay when they land while the clock is asked", async () => {
    const root = await repository();
    const at = Date.now();
    const later = at + 1;
    const tried =
      (time: number, reason: string | null): PreparationCacheStore["tried"] =>
      () =>
        new Map([
          [
            "ranker",
            {
              at: time,
              unstored: reason === null ? null : { cache: "ranker", code: FAILED, reason },
            },
          ],
        ]);
    const input = { root, store: { now: () => later, tried: tried(later, "EACCES") } };
    // The other try ends just as this one asks for the time, which is before that record's.
    const path = resolve(root, STOPPED_PREPARATION_DIRECTORY, `ranker.${later}.json`);
    await settlingStoppedPreparation(input, () => Promise.resolve());
    const written = await readFile(path, "utf8");
    await rm(path);
    const now = () => {
      writeFileSync(path, written);
      return at;
    };
    await settlingStoppedPreparation({ root, store: { now, tried: tried(at, null) } }, () =>
      Promise.resolve(),
    );
    expect((await readStoppedPreparationRecords(root)).records).toHaveLength(1);
  });

  it("name each file that does not read, with why", async () => {
    const root = await repository();
    const folder = resolve(root, STOPPED_PREPARATION_DIRECTORY);
    await mkdir(resolve(folder, "corpus.1.json"), { recursive: true });
    const left = (cache: string, code: string) =>
      JSON.stringify({ schemaVersion: 1, unstored: { cache, code } });
    const unsafe = "preparation_cache_directory_unsafe";
    for (const [file, text] of [
      ["file-reads.1.json", "{"],
      ["ranker.1.json", left("ranker", "a_later_code")],
      ["scan-index.1.json", left("ranker", unsafe)],
      ["a-later-cache.1.json", left("ranker", unsafe)],
      ["ranker.json", left("ranker", unsafe)],
      [`ranker.${"9".repeat(17)}.json`, left("ranker", unsafe)],
    ] as const)
      await writeFile(resolve(folder, file), text);
    const { records, unread } = await readStoppedPreparationRecords(root);
    expect(records).toEqual([]);
    expect(new Map(unread.map(({ path, reason }) => [path, reason]))).toEqual(
      new Map(
        [
          ["corpus.1.json", "EISDIR"],
          ["file-reads.1.json", "invalid"],
          ["ranker.1.json", "invalid"],
          ["scan-index.1.json", "invalid"],
          ["a-later-cache.1.json", "invalid"],
          ["ranker.json", "invalid"],
          [`ranker.${"9".repeat(17)}.json`, "invalid"],
        ].map(([file, reason]) => [`${STOPPED_PREPARATION_DIRECTORY}/${file}`, reason]),
      ),
    );
  });

  it("are unread as a whole when their folder is not one", async () => {
    const root = await repository();
    const folder = resolve(root, STOPPED_PREPARATION_DIRECTORY);
    await mkdir(dirname(folder), { recursive: true });
    await writeFile(folder, "not a folder");
    expect(await readStoppedPreparationRecords(root)).toEqual({
      records: [],
      unread: [{ path: STOPPED_PREPARATION_DIRECTORY, reason: "ENOTDIR" }],
    });
  });
});
