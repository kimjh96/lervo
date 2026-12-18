import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { relative, resolve } from "node:path";

import { applyInitPlan, createInitPlan, lervoRelativePaths } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  RepositoryKnowledgeQueryIndex,
} from "../src/index.js";
import * as conceptRegistryRead from "../src/concept-registry-read.js";
import { PreparationCacheStore } from "../src/preparation-cache-shards.js";
import * as publicationFiles from "../src/repository-publication-files.js";
import type { PreparationCacheName } from "../src/types.js";

const shardDirectory = ".lervo/state/knowledge/indexes/query-preparation/corpus.shards";
const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** Moves the clock the preparation reads past the racy window, so that stamps vouch for bytes. */
function pastRacyWindow() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(vi.getRealSystemTime() + 5_000);
}

/**
 * Sets the clock the preparation reads just inside the racy window of one file's last change, so
 * that its stamp cannot vouch for its bytes while files written before it, such as the concept
 * files, are past their window.
 */
async function withinRacyWindowOf(file: string) {
  const { ctimeNs } = await stat(file, { bigint: true });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Number(ctimeNs / 1_000_000n) + 1_999);
}

async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-concept-reads-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_conceptreads" }));
  await mkdir(resolve(root, "docs/specifications"), { recursive: true });
  await writeFile(resolve(root, "README.md"), "# Repository\n\nAmberconcept readiness.\n");
  await writeFile(
    resolve(root, "docs/specifications/runtime.md"),
    "# Runtime\n\nKeep amberconcept observable.\n",
  );
  await writeFile(
    resolve(root, "docs/specifications/storage.md"),
    "# Storage\n\nAmberconcept storage stays local.\n",
  );
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root }),
    new Date("2026-12-01T00:00:00Z"),
    () => undefined,
  );
  return root;
}

const queries = ["amberconcept", "runtime observable", "storage local"];

async function answers(root: string, preparationCache: "reuse" | "disabled") {
  const index = await RepositoryKnowledgeQueryIndex.prepare({
    repositoryRoot: root,
    preparationCache,
  });
  return queries.map((query) => index.query({ query }));
}

/**
 * Prepares with reuse and reports which concept files and publications it read, by
 * repository-relative path, and the answers a preparation without any cache gives.
 */
async function prepared(root: string) {
  const concepts = vi.spyOn(conceptRegistryRead, "readConceptRegistryFile");
  const publications = vi.spyOn(publicationFiles, "readSafePublication");
  concepts.mockClear();
  publications.mockClear();
  const results = await answers(root, "reuse");
  const read = {
    // The same reader reads bundles, which every preparation reads whole.
    concepts: concepts.mock.calls
      .map(([path]) => relative(root, path))
      .filter((path) => path.startsWith(`${lervoRelativePaths.knowledgeStructuralConcepts}/`))
      .sort(),
    // The preparation caches are read through the same safe reader; they are not publications.
    publications: publications.mock.calls
      .map(([, path]) => path)
      .filter((path) => !path.startsWith(`${lervoRelativePaths.state}/`))
      .sort(),
  };
  concepts.mockRestore();
  publications.mockRestore();
  return { results, expected: await answers(root, "disabled"), read };
}

/** Publications the walk leaves out are read by every preparation; they are not kept. */
async function generatedPublications(root: string): Promise<string[]> {
  const directory = resolve(root, "docs/knowledge");
  return (await readdir(directory)).map((name) => `docs/knowledge/${name}`).sort();
}

async function shardFiles(root: string): Promise<Set<string>> {
  return new Set(await readdir(resolve(root, shardDirectory)));
}

async function conceptFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const walk = async (directory: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else files.push(relative(root, path));
    }
  };
  await walk(resolve(root, lervoRelativePaths.knowledgeStructuralConcepts));
  return files.sort();
}

async function runtimeConceptFile(root: string): Promise<string> {
  for (const file of await conceptFiles(root))
    if ((await readFile(resolve(root, file), "utf8")).includes("docs/specifications/runtime.md"))
      return file;
  throw new Error("No concept file describes docs/specifications/runtime.md.");
}

describe("prepared concept reads (pli_6dcbd9c3)", () => {
  it("reads and stores again only the publication an edit touched", async () => {
    const root = await repository();
    pastRacyWindow();
    const first = await prepared(root);
    expect(first.results).toEqual(first.expected);
    expect(first.read.concepts).toEqual(await conceptFiles(root));
    const before = await shardFiles(root);

    await appendFile(resolve(root, "docs/specifications/runtime.md"), "\nAmberconcept edited.\n");
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.results).toEqual(after.expected);
    expect(after.read.concepts).toEqual([]);
    expect(after.read.publications).toEqual(
      ["docs/specifications/runtime.md", ...(await generatedPublications(root))].sort(),
    );
    const stored = [...(await shardFiles(root))].filter((file) => !before.has(file));
    expect(stored).toHaveLength(1);
  });

  it("reads again only the concept file an edit touched, and keeps what it read", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    const edited = await runtimeConceptFile(root);
    const file = resolve(root, edited);
    await writeFile(file, (await readFile(file, "utf8")).replace(/^title: .*$/mu, "title: Moved"));
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.results).toEqual(after.expected);
    expect(after.read.concepts).toEqual([edited]);
    expect(after.results[1]!.hits.map((hit) => hit.title)).toContain("Moved");
    // Nothing changed since: the whole prepared corpus is reused, so it holds the new read.
    const again = await prepared(root);
    expect(again.read.concepts).toEqual([]);
    expect(again.read.publications).toEqual([]);
    expect(again.results).toEqual(again.expected);
  });

  it("keeps no publication read whose stamp was taken within the racy window", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    const edited = resolve(root, "docs/specifications/runtime.md");
    await appendFile(edited, "\nAmberconcept racy.\n");
    await withinRacyWindowOf(edited);
    expect((await prepared(root)).read.publications).toContain("docs/specifications/runtime.md");
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.results).toEqual(after.expected);
    expect(after.read.publications).toContain("docs/specifications/runtime.md");
  });

  it("keeps no concept read whose stamp was taken within the racy window", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    const edited = await runtimeConceptFile(root);
    await appendFile(resolve(root, edited), "\n");
    await withinRacyWindowOf(resolve(root, edited));
    expect((await prepared(root)).read.concepts).toEqual([edited]);
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.results).toEqual(after.expected);
    expect(after.read.concepts).toEqual([edited]);
  });

  it("reads a publication again once the walk no longer reaches it", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    // The file keeps its inode and stamp, but a link now stands on its path, so a safe read refuses.
    await rename(resolve(root, "docs/specifications"), resolve(root, "docs/moved"));
    await symlink("moved", resolve(root, "docs/specifications"));
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.results).toEqual(after.expected);
    expect(after.read.publications).toContain("docs/specifications/runtime.md");
    expect(after.results[1]!.hits.map((hit) => hit.path)).not.toContain(
      "docs/specifications/runtime.md",
    );
  });

  // Orin's probe in the review of #1838: reads kept under other scan inputs answer for them.
  it("keeps no read across a change of the scan inputs, such as a smaller file byte limit", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    const policy = resolve(root, ".lervo/knowledge/policy.yaml");
    const text = await readFile(policy, "utf8");
    expect(text).toMatch(/maxFileBytes: \d+/u);
    await writeFile(policy, text.replace(/maxFileBytes: \d+/u, "maxFileBytes: 40"));
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.results).toEqual(after.expected);
    // Under the smaller limit the specifications are no longer searched, so the bound is exercised.
    expect(after.results[1]!.hits.map((hit) => hit.path)).not.toContain(
      "docs/specifications/runtime.md",
    );
  });

  // Orin's M10 in the review of #1838: a witness names concept reads, so it is stored only after them.
  it("stores no witness when the concept reads it names were not stored", async () => {
    const root = await repository();
    pastRacyWindow();
    const store = PreparationCacheStore.prototype as unknown as {
      writeOne(name: PreparationCacheName, projection: unknown): Promise<unknown>;
    };
    const writeOne = store.writeOne;
    vi.spyOn(store, "writeOne").mockImplementation(function (
      this: unknown,
      name: PreparationCacheName,
      projection: unknown,
    ) {
      if (name === "corpus") return Promise.reject(new Error("corpus write refused by the test"));
      return writeOne.call(this, name, projection);
    });
    const index = await RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root });
    expect(index.query({ query: "amberconcept" }).unstoredPreparationCaches).toContainEqual(
      expect.objectContaining({ cache: "corpus", code: "preparation_cache_write_failed" }),
    );
    const stored = await readdir(resolve(root, shardDirectory, ".."));
    expect(stored.filter((name) => name.startsWith("corpus-witness"))).toEqual([]);
    vi.mocked(store.writeOne).mockRestore();
    const after = await prepared(root);
    expect(after.results).toEqual(after.expected);
  });
});
