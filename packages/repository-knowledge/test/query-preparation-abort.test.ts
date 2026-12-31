import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it, vi } from "vitest";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  queryRepositoryKnowledge,
  RepositoryKnowledgeQueryIndex,
  type RepositoryKnowledgeQueryRanker,
} from "../src/index.js";
import * as conceptRegistryRead from "../src/concept-registry-read.js";
import * as impact from "../src/impact.js";
import * as preparationCacheFile from "../src/preparation-cache-file.js";
import type { PreparationCacheName } from "../src/types.js";
import * as queryPublications from "../src/query-publications.js";
import * as publicationFiles from "../src/repository-publication-files.js";
import * as storeReader from "../src/store-reader.js";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function registeredRepository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-query-abort-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_queryabort" }));
  await mkdir(resolve(root, "docs/specifications"), { recursive: true });
  await writeFile(resolve(root, "README.md"), "# Repository\n");
  await writeFile(
    resolve(root, "docs/specifications/runtime.md"),
    "# Cobaltabort\n\nKeep cobaltabort observable.\n",
  );
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root }),
    new Date(),
    () => undefined,
  );
  return root;
}

const preparationCaches: PreparationCacheName[] = [
  "file-reads",
  "source-units",
  "ranker",
  "corpus",
  "corpus-witness",
  "scan-index",
  "patch-readings",
];

/** The projections a preparation left on disk for the next process. */
async function storedCaches(root: string): Promise<PreparationCacheName[]> {
  const stored = await Promise.all(
    preparationCaches.map((name) =>
      stat(resolve(root, preparationCacheFile.preparationCachePath(name))).then(
        () => name,
        () => null,
      ),
    ),
  );
  return stored.filter((name) => name !== null);
}

/** What a stopped preparation keeps (ADR-0838): the per-file caches of its finished scan. */
const scanCaches: PreparationCacheName[] = ["file-reads", "source-units"];

/** Runs the real stage, then gives up as a passed deadline does while that stage was running. */
function abortAfter(module: object, name: string, controller: AbortController) {
  const stages = module as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const original = stages[name];
  if (original === undefined) throw new TypeError(`No stage named ${name}.`);
  vi.spyOn(stages, name).mockImplementation(async (...args: unknown[]) => {
    const value = await original(...args);
    controller.abort();
    return value;
  });
}

it("reads nothing once the caller has already given up", async () => {
  const root = await registeredRepository();
  const analyze = vi.spyOn(impact, "analyzeRepositoryKnowledgeImpact");
  await expect(
    RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root, signal: AbortSignal.abort() }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(analyze).not.toHaveBeenCalled();
  expect(await storedCaches(root)).toEqual([]);
});

it("hands a query's signal to its preparation", async () => {
  const root = await registeredRepository();
  const analyze = vi.spyOn(impact, "analyzeRepositoryKnowledgeImpact");
  await expect(
    queryRepositoryKnowledge({
      repositoryRoot: root,
      query: "cobaltabort",
      signal: AbortSignal.abort(),
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(analyze).not.toHaveBeenCalled();
});

// Each preparation stage, when the deadline passes during it, is the last one that runs.
it.each([
  {
    stage: "impact analysis",
    abort: (controller: AbortController) =>
      abortAfter(impact, "analyzeRepositoryKnowledgeImpact", controller),
    // Impact analysis reads claims itself; only the query preparation reads concept files.
    next: () => {
      const read = vi.spyOn(storeReader, "loadStoredConcepts");
      return () => expect(read).not.toHaveBeenCalled();
    },
  },
  {
    stage: "stored concepts",
    abort: (controller: AbortController) =>
      abortAfter(storeReader, "loadStoredConcepts", controller),
    next: () => {
      const read = vi.spyOn(queryPublications, "readKnowledgeQueryPublications");
      return () => expect(read).not.toHaveBeenCalled();
    },
  },
  {
    stage: "publication reads",
    abort: (controller: AbortController) =>
      abortAfter(queryPublications, "readKnowledgeQueryPublications", controller),
    next: () => () => undefined,
  },
])("stops after $stage when the deadline passes during it", async ({ abort, next }) => {
  const root = await registeredRepository();
  const controller = new AbortController();
  abort(controller);
  const expectFollowingSkipped = next();
  const prepareRanker = vi.fn(() => ({ rank: () => [] }) as never);
  const ranker: RepositoryKnowledgeQueryRanker = { prepare: prepareRanker };
  await expect(
    RepositoryKnowledgeQueryIndex.prepare({
      repositoryRoot: root,
      ranker,
      signal: controller.signal,
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expectFollowingSkipped();
  expect(prepareRanker).not.toHaveBeenCalled();
  expect(await storedCaches(root)).toEqual(scanCaches);
});

it("stores only the scan's caches when the deadline passes while the ranker prepares", async () => {
  const root = await registeredRepository();
  const controller = new AbortController();
  const ranker: RepositoryKnowledgeQueryRanker = {
    prepare: () => {
      controller.abort();
      return { rank: () => [] } as never;
    },
  };
  await expect(
    RepositoryKnowledgeQueryIndex.prepare({
      repositoryRoot: root,
      ranker,
      signal: controller.signal,
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(await storedCaches(root)).toEqual(scanCaches);
});

// Inside a stage, the signal stops the next file read, so a rejected query does not read on
// through every concept or publication after it has printed (pli_c34ea3f5).
it("reads no concept or publication file once the signal has aborted", async () => {
  const root = await registeredRepository();
  const readConcept = vi.spyOn(conceptRegistryRead, "readConceptRegistryFile");
  const readPublication = vi.spyOn(publicationFiles, "readSafePublication");
  const concepts = await storeReader.loadStoredConcepts(root);
  expect(readConcept).toHaveBeenCalled();
  readConcept.mockClear();
  await expect(
    storeReader.loadStoredConcepts(root, undefined, AbortSignal.abort()),
  ).rejects.toMatchObject({ name: "AbortError" });
  await expect(
    queryPublications.readKnowledgeQueryPublications(
      root,
      concepts,
      1024 * 1024,
      AbortSignal.abort(),
    ),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(readConcept).not.toHaveBeenCalled();
  expect(readPublication).not.toHaveBeenCalled();
});

it("hands its signal to the concept and publication reads", async () => {
  const root = await registeredRepository();
  const controller = new AbortController();
  const concepts = vi.spyOn(storeReader, "loadStoredConcepts");
  const publications = vi.spyOn(queryPublications, "readKnowledgeQueryPublications");
  await RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root, signal: controller.signal });
  expect(concepts).toHaveBeenCalledWith(root, undefined, controller.signal, {
    known: expect.any(Function),
  });
  expect(publications).toHaveBeenCalledWith(
    root,
    expect.any(Array),
    expect.any(Number),
    controller.signal,
    expect.any(Function),
  );
});
