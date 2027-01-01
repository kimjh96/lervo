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
import { deserialize } from "node:v8";

import { applyInitPlan, createInitPlan, lervoRelativePaths } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  RepositoryKnowledgeQueryIndex,
} from "../src/index.js";
import * as conceptRegistryRead from "../src/concept-registry-read.js";
import { UNVOUCHED_STAMP } from "../src/file-stamp.js";
import { sha256 } from "../src/integrity.js";
import { PREPARATION_FILE_HEADER_BYTES } from "../src/preparation-cache-file.js";
import { PreparationCacheStore } from "../src/preparation-cache-shards.js";
import { conceptReadsProjection, type KeptConceptRead } from "../src/prepared-concept-reads.js";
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
  return (await readdir(directory))
    .filter((name) => name.endsWith(".md"))
    .map((name) => `docs/knowledge/${name}`)
    .sort();
}

/** The keys each stored corpus shard file holds, by file name. */
async function shardKeys(root: string): Promise<Map<string, Set<string>>> {
  const directory = resolve(root, shardDirectory);
  const shards = new Map<string, Set<string>>();
  for (const file of await readdir(directory)) {
    const bytes = await readFile(resolve(directory, file));
    const { value } = deserialize(bytes.subarray(PREPARATION_FILE_HEADER_BYTES)) as {
      value: [string, unknown][];
    };
    shards.set(file, new Set(value.map(([key]) => key)));
  }
  return shards;
}

/** The keys of the corpus projection the manifest names now. */
async function corpusKeys(root: string): Promise<Set<string>> {
  const projection = await new PreparationCacheStore(root, () => Date.now()).read("corpus");
  return new Set((projection?.entries ?? []).map(([key]) => key));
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
    const before = await shardKeys(root);
    const keysBefore = await corpusKeys(root);

    await appendFile(resolve(root, "docs/specifications/runtime.md"), "\nAmberconcept edited.\n");
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.results).toEqual(after.expected);
    expect(after.read.concepts).toEqual([]);
    // Only the edited file is read; nothing scans the repository again (ADR-0990).
    expect(after.read.publications).toEqual(["docs/specifications/runtime.md"]);
    // A record's key binds the stamps it was read under, so the edit moved the one record it
    // touched to a new key, and every other record kept its key.
    const keysAfter = await corpusKeys(root);
    const left = [...keysBefore].filter((key) => !keysAfter.has(key));
    const joined = [...keysAfter].filter((key) => !keysBefore.has(key));
    expect(left).toHaveLength(1);
    expect(joined).toHaveLength(1);
    // Only the shard the record joined, and the one it left when others stay there, are stored
    // again; they are one shard when both keys fall in it (pli_6dcbd9c3).
    const shards = await shardKeys(root);
    const stored = [...shards.keys()].filter((file) => !before.has(file));
    expect(stored.filter((file) => shards.get(file)!.has(joined[0]!))).toHaveLength(1);
    for (const file of stored) {
      const keys = shards.get(file)!;
      const leftShard = [...before.values()].some(
        (old) =>
          old.has(left[0]!) &&
          old.size === keys.size + (keys.has(joined[0]!) ? 0 : 1) &&
          [...keys].every((key) => key === joined[0] || old.has(key)),
      );
      expect(keys.has(joined[0]!) || leftShard).toBe(true);
    }
    expect(stored.length).toBeLessThanOrEqual(2);
  });

  it("reads only the edited and the added publication when a new file needs a full scan", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    await appendFile(resolve(root, "docs/specifications/runtime.md"), "\nAmberconcept edited.\n");
    await writeFile(resolve(root, "docs/specifications/added.md"), "# Added\n\nAmberconcept.\n");
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.results).toEqual(after.expected);
    expect(after.read.concepts).toEqual([]);
    expect(after.read.publications).toEqual(
      [
        "docs/specifications/added.md",
        "docs/specifications/runtime.md",
        ...(await generatedPublications(root)),
      ].sort(),
    );
  });

  it("reads again only the concept file an edit touched, and keeps what it read", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    const edited = await runtimeConceptFile(root);
    const file = resolve(root, edited);
    // A document's title follows its text (ADR-0906); its assurance is what the file registers.
    await writeFile(
      file,
      (await readFile(file, "utf8")).replace(/^assurance: .*$/mu, "assurance: human_reviewed"),
    );
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.results).toEqual(after.expected);
    expect(after.read.concepts).toEqual([edited]);
    expect(
      after.results[1]!.hits.find(({ path }) => path === "docs/specifications/runtime.md"),
    ).toMatchObject({ assurance: "human_reviewed" });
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
    const stored = await new PreparationCacheStore(root, () => Date.now()).read("corpus");
    const reads = (stored?.entries ?? []).map(([, read]) => read as KeptConceptRead);
    expect(reads.filter(({ stamp }) => stamp === UNVOUCHED_STAMP).map(({ file }) => file)).toEqual([
      edited,
    ]);
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.results).toEqual(after.expected);
    expect(after.read.concepts).toEqual([edited]);
  });

  // The store writes a record again only under another key (ADR-0831).
  it("keys a read that no stamp vouched for by its value", () => {
    const keyed = (stamp: string, title: string, content: string) => {
      const text = { content, contentHash: sha256(content), byteCount: content.length };
      const concept = { title } as KeptConceptRead["concept"];
      const read = { file: "concept.yaml", stamp, concept, publication: { stamp, text } };
      const key = { build: "build", inputs: "inputs" };
      return conceptReadsProjection([{ key: undefined, read }], key).keys[0];
    };
    const first = keyed(UNVOUCHED_STAMP, "One", "# One\n");
    expect(keyed(UNVOUCHED_STAMP, "One", "# One\n")).toBe(first);
    expect(keyed(UNVOUCHED_STAMP, "Two", "# One\n")).not.toBe(first);
    expect(keyed(UNVOUCHED_STAMP, "One", "# Two\n")).not.toBe(first);
    expect(keyed("1:2", "One", "# One\n")).not.toBe(first);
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
