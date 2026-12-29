import { appendFile, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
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
} from "../src/index.js";
import { preparationCachePath } from "../src/preparation-cache-file.js";
import * as fileSource from "../src/scanner-file-source.js";
import type { PreparationCacheName } from "../src/types.js";

// ADR-0838 item 4: a stopped preparation has no result, so what it could not store is recorded.

/** Beside the caches' own folder, `indexes`. */
const STOPPED_PREPARATION_DIRECTORY = ".lervo/state/knowledge/stopped-preparation";

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A registered repository with ten code files, seen past the files' racy window. */
async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-stopped-preparation-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_stoppedpreparation" }));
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
    await complete(root);
    expect(await recorded(root)).toEqual([]);
  });

  it("is recorded when a scan was stopped, and stays while each query only stops", async () => {
    const root = await repository();
    await block(root, "file-reads");
    await stopWhileReading(root);
    expect(await recorded(root)).toEqual([["file-reads", FAILED]]);
    await stopWhileReading(root);
    expect(await recorded(root)).toEqual([["file-reads", FAILED]]);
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

  it("is named by the result of a query that began before the stop and completes after it", async () => {
    const root = await repository();
    await complete(root);
    for (const path of CODE) await appendFile(resolve(root, path), "export const more = 2;\n");
    vi.setSystemTime(Date.now() + 60_000);
    const long = await heldAfterScan(root);
    await block(root, "patch-readings");
    await stopWhileReading(root);
    expect(await recorded(root)).toEqual([["patch-readings", FAILED]]);
    const result = (await long.release()).query({ query: "umberstop" });
    expect(result.unstoredPreparationCaches).toEqual([
      expect.objectContaining({ cache: "patch-readings", code: FAILED }),
    ]);
    expect(await recorded(root)).toEqual([]);
  });

  it("stays when a query that stored the cache before the stop ends after it", async () => {
    const root = await repository();
    const long = await heldAfterScan(root);
    vi.setSystemTime(Date.now() + 1_000);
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
    vi.setSystemTime(Date.now() + 1_000);
    await block(root, "file-reads");
    await failLint(root);
    await expect(long.stop()).rejects.toThrow("the query stopped");
    expect(await recorded(root)).toEqual([["file-reads", FAILED]]);
  });

  it("is recorded by a lint, which forgets only the caches a lint tries", async () => {
    const root = await repository();
    await complete(root);
    for (const path of CODE) await appendFile(resolve(root, path), "export const more = 2;\n");
    vi.setSystemTime(Date.now() + 60_000);
    await block(root, "patch-readings");
    await stopWhileReading(root);
    await block(root, "file-reads");
    await failLint(root);
    expect(await recorded(root)).toEqual([
      ["file-reads", FAILED],
      ["patch-readings", FAILED],
    ]);
    const lint = await lintRepositoryKnowledge(root, { preparationCache: "reuse" });
    expect(lint.unstoredPreparationCaches).toEqual([
      expect.objectContaining({ cache: "file-reads", code: FAILED }),
    ]);
    expect(await recorded(root)).toEqual([["patch-readings", FAILED]]);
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
    const file = resolve(root, STOPPED_PREPARATION_DIRECTORY, "file-reads.json");
    await rm(file);
    await mkdir(file);
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    await complete(root);
    expect(warning.mock.calls).toEqual([
      [
        expect.stringMatching(/could not remove .*stopped-preparation\/file-reads\.json/u),
        { type: "LervoPreparationWarning", code: FAILED },
      ],
    ]);
  });

  it("writes and removes nothing through a linked folder", async () => {
    const root = await repository();
    const outside = await mkdtemp(resolve(tmpdir(), "lervo-stopped-outside-"));
    roots.push(outside);
    await writeFile(resolve(outside, "file-reads.json"), "{}");
    const folder = resolve(root, STOPPED_PREPARATION_DIRECTORY);
    await mkdir(dirname(folder), { recursive: true });
    await symlink(outside, folder);
    await complete(root);
    await block(root, "source-units");
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    await failLint(root);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(await readdir(outside)).toEqual(["file-reads.json"]);
  });
});

describe("the records of stopped preparations", () => {
  it("are none where no preparation was stopped", async () => {
    const root = await repository();
    expect(await readStoppedPreparationRecords(root)).toEqual({ records: [], unread: [] });
  });

  it("name each file that does not read, with why", async () => {
    const root = await repository();
    const folder = resolve(root, STOPPED_PREPARATION_DIRECTORY);
    await mkdir(resolve(folder, "corpus.json"), { recursive: true });
    await writeFile(resolve(folder, "file-reads.json"), "{");
    const unstored = { cache: "ranker", code: "a_later_code" };
    await writeFile(
      resolve(folder, "ranker.json"),
      JSON.stringify({ schemaVersion: 1, at: "2026-12-29T00:00:00.000Z", unstored }),
    );
    expect(await readStoppedPreparationRecords(root)).toEqual({
      records: [],
      unread: [
        { path: `${STOPPED_PREPARATION_DIRECTORY}/corpus.json`, reason: "EISDIR" },
        { path: `${STOPPED_PREPARATION_DIRECTORY}/file-reads.json`, reason: "invalid" },
        { path: `${STOPPED_PREPARATION_DIRECTORY}/ranker.json`, reason: "invalid" },
      ],
    });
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
