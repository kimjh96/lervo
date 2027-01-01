import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it, vi } from "vitest";

import * as impact from "../src/impact.js";
import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  RepositoryKnowledgeQueryIndex,
} from "../src/index.js";
import { PREPARATION_CACHE_DIRECTORY } from "../src/preparation-cache-file.js";
import { extractUnitsWithOutcome } from "../src/repository-source-units.js";
import { readObservedSourceText, readRepositoryFile } from "../src/scanner-file-source.js";

// ADR-0838: a preparation that a deadline or a failure stops keeps the readings and extractions
// its scan finished, so the next query does only the part the stopped one did not reach.

vi.mock("../src/scanner-file-source.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/scanner-file-source.js")>();
  return {
    ...original,
    readRepositoryFile: vi.fn(original.readRepositoryFile),
    readObservedSourceText: vi.fn(original.readObservedSourceText),
  };
});

vi.mock("../src/repository-source-units.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/repository-source-units.js")>();
  return { ...original, extractUnitsWithOutcome: vi.fn(original.extractUnitsWithOutcome) };
});

const originals = {
  readRepositoryFile: vi.mocked(readRepositoryFile).getMockImplementation()!,
  readObservedSourceText: vi.mocked(readObservedSourceText).getMockImplementation()!,
  extractUnitsWithOutcome: vi.mocked(extractUnitsWithOutcome).getMockImplementation()!,
};

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(readRepositoryFile).mockImplementation(originals.readRepositoryFile).mockClear();
  vi.mocked(readObservedSourceText)
    .mockImplementation(originals.readObservedSourceText)
    .mockClear();
  vi.mocked(extractUnitsWithOutcome)
    .mockImplementation(originals.extractUnitsWithOutcome)
    .mockClear();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const NAMES = ["alpha", "beta", "gamma", "delta", "epsilon"];

async function registeredRepository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-query-keeps-scan-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_querykeepsscan" }));
  await mkdir(resolve(root, "docs/specifications"), { recursive: true });
  await writeFile(resolve(root, "README.md"), "# Repository\n\nKeep cobaltkeep reused.\n");
  for (const name of NAMES) {
    await writeFile(
      resolve(root, `docs/specifications/${name}.md`),
      `# ${name}\n\nThe ${name} section of cobaltkeep.\n`,
    );
  }
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root }),
    new Date(),
    () => undefined,
  );
  // Each query observes from a minute on, past every fixture file's racy window.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 60_000);
  return root;
}

function pathsOf(mock: typeof readRepositoryFile | typeof readObservedSourceText) {
  return vi.mocked(mock).mock.calls.map((call) => call[1].path);
}

function extractedPaths() {
  return vi.mocked(extractUnitsWithOutcome).mock.calls.map((call) => call[1].path);
}

/**
 * Completes one query, then changes the named specifications and adds one, as the next query sees
 * them. That query patches the kept corpus (ADR-0990, ADR-1185).
 */
async function changedAfterCompleteQuery(root: string, names: string[]) {
  await RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root });
  for (const name of names) {
    await appendFile(resolve(root, `docs/specifications/${name}.md`), `\nChanged ${name}.\n`);
  }
  await writeFile(resolve(root, "docs/specifications/added.md"), "# added\n\nNew cobaltkeep.\n");
  nextQuery();
  return [...names, "added"].map((name) => `docs/specifications/${name}.md`);
}

/** The same where the next query scans, which it does once the corpus it would patch is lost. */
async function changedBeforeScan(root: string, names: string[]) {
  const changed = await changedAfterCompleteQuery(root, names);
  await rm(resolve(root, PREPARATION_CACHE_DIRECTORY, "corpus-witness.cache"));
  return changed;
}

/** Clears what the stopped query did and moves the clock on, as the next query sees it. */
function nextQuery() {
  for (const mock of [readRepositoryFile, readObservedSourceText, extractUnitsWithOutcome]) {
    vi.mocked(mock).mockClear();
  }
  vi.setSystemTime(Date.now() + 60_000);
}

it("rereads only the files a scan stopped by the deadline did not reach", async () => {
  const root = await registeredRepository();
  const controller = new AbortController();
  vi.mocked(readRepositoryFile).mockImplementation(async (...args) => {
    const read = await originals.readRepositoryFile(...args);
    if (vi.mocked(readRepositoryFile).mock.calls.length === 2) controller.abort();
    return read;
  });
  await expect(
    RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root, signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  const reached = pathsOf(readRepositoryFile);
  expect(reached).toHaveLength(2);
  vi.mocked(readRepositoryFile).mockImplementation(originals.readRepositoryFile);
  nextQuery();
  await RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root });
  const reread = pathsOf(readRepositoryFile);
  expect(reread.length).toBeGreaterThan(0);
  expect(reread.filter((path) => reached.includes(path))).toEqual([]);
});

it("neither reads nor extracts again after the deadline passes during impact analysis", async () => {
  const root = await registeredRepository();
  const controller = new AbortController();
  const analyze = impact.analyzeRepositoryKnowledgeImpact;
  vi.spyOn(impact, "analyzeRepositoryKnowledgeImpact").mockImplementation(async (...args) => {
    const report = await analyze(...args);
    controller.abort();
    return report;
  });
  await expect(
    RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root, signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(vi.mocked(extractUnitsWithOutcome)).toHaveBeenCalled();
  nextQuery();
  await RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root });
  expect(pathsOf(readRepositoryFile)).toEqual([]);
  expect(pathsOf(readObservedSourceText)).toEqual([]);
  expect(vi.mocked(extractUnitsWithOutcome)).not.toHaveBeenCalled();
});

it("extracts again only the sources a scan that failed did not finish", async () => {
  const root = await registeredRepository();
  vi.mocked(extractUnitsWithOutcome).mockImplementation((...args) => {
    if (vi.mocked(extractUnitsWithOutcome).mock.calls.length === 3) {
      throw new Error("The third extraction fails.");
    }
    return originals.extractUnitsWithOutcome(...args);
  });
  await expect(RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root })).rejects.toThrow(
    "The third extraction fails.",
  );
  const finished = vi
    .mocked(extractUnitsWithOutcome)
    .mock.calls.slice(0, 2)
    .map((call) => call[1].path);
  vi.mocked(extractUnitsWithOutcome).mockImplementation(originals.extractUnitsWithOutcome);
  nextQuery();
  await RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root });
  const extracted = vi.mocked(extractUnitsWithOutcome).mock.calls.map((call) => call[1].path);
  expect(extracted.length).toBeGreaterThan(0);
  expect(extracted.filter((path) => finished.includes(path))).toEqual([]);
  // The files were all read before extraction began, and those readings were kept as well.
  expect(pathsOf(readRepositoryFile)).toEqual([]);
});

// A stopped attempt sees only part of what the stored caches hold; what it did not reach stays
// stored, so a scan stopped after a complete one costs the next query only the changed
// and added files.
it("keeps the readings a scan stopped while reading did not reach after a complete query", async () => {
  const root = await registeredRepository();
  const changed = await changedBeforeScan(root, ["alpha", "beta", "gamma"]);
  const controller = new AbortController();
  vi.mocked(readRepositoryFile).mockImplementation(async (...args) => {
    const read = await originals.readRepositoryFile(...args);
    if (vi.mocked(readRepositoryFile).mock.calls.length === 1) controller.abort();
    return read;
  });
  await expect(
    RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root, signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(pathsOf(readRepositoryFile)).toHaveLength(1);
  vi.mocked(readRepositoryFile).mockImplementation(originals.readRepositoryFile);
  nextQuery();
  await RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root });
  expect(pathsOf(readRepositoryFile).length).toBeGreaterThan(0);
  expect(pathsOf(readRepositoryFile).filter((path) => !changed.includes(path))).toEqual([]);
  expect(extractedPaths().filter((path) => !changed.includes(path))).toEqual([]);
});

it("keeps the extractions a scan stopped while extracting did not reach after a complete query", async () => {
  const root = await registeredRepository();
  const changed = await changedBeforeScan(root, ["alpha", "beta"]);
  vi.mocked(extractUnitsWithOutcome).mockImplementation((...args) => {
    if (vi.mocked(extractUnitsWithOutcome).mock.calls.length === 1) {
      throw new Error("The first extraction fails.");
    }
    return originals.extractUnitsWithOutcome(...args);
  });
  await expect(RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root })).rejects.toThrow(
    "The first extraction fails.",
  );
  // A scan reads every file before it extracts one; a patch takes them one at a time.
  expect(pathsOf(readRepositoryFile).sort()).toEqual([...changed].sort());
  vi.mocked(extractUnitsWithOutcome).mockImplementation(originals.extractUnitsWithOutcome);
  nextQuery();
  await RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root });
  expect([...extractedPaths()].sort()).toEqual([...changed].sort());
  expect(pathsOf(readRepositoryFile)).toEqual([]);
});

it("reads again only the file whose extraction failed in a patch", async () => {
  const root = await registeredRepository();
  const changed = await changedAfterCompleteQuery(root, ["alpha", "beta"]);
  vi.mocked(extractUnitsWithOutcome).mockImplementation((...args) => {
    if (vi.mocked(extractUnitsWithOutcome).mock.calls.length === changed.length) {
      throw new Error("The last extraction fails.");
    }
    return originals.extractUnitsWithOutcome(...args);
  });
  await expect(RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root })).rejects.toThrow(
    "The last extraction fails.",
  );
  expect(extractedPaths().sort()).toEqual([...changed].sort());
  const failed = extractedPaths().at(-1);
  vi.mocked(extractUnitsWithOutcome).mockImplementation(originals.extractUnitsWithOutcome);
  nextQuery();
  await RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root });
  expect(pathsOf(readRepositoryFile)).toEqual([failed]);
  expect(extractedPaths()).toEqual([failed]);
});
