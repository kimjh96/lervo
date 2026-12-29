import { execFile } from "node:child_process";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { deserialize, serialize } from "node:v8";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import type { SkillManifest } from "@lervo/schemas";
import { hashSkillPackage } from "@lervo/skills";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  RepositoryKnowledgeQueryIndex,
} from "../src/index.js";
import { sha256, stableId } from "../src/integrity.js";
import { KeptScanIndex } from "../src/kept-scan-index.js";
import { legacyPublicationSnapshotId } from "../src/legacy-snapshot-ids.js";
import { loadRepositoryKnowledgePolicy } from "../src/policy.js";
import { PreparationCacheStore } from "../src/preparation-cache-shards.js";
import { generatedKnowledgePaths } from "../src/repository-publication-files.js";
import * as queryPublications from "../src/query-publications.js";
import * as fileSource from "../src/scanner-file-source.js";
import * as scanner from "../src/scanner.js";
import { createDocumentMoveLineage } from "../src/source-lineage.js";
import * as storeReader from "../src/store-reader.js";
import type { StoredClaim } from "../src/store-reader.js";
import { structuralBundleDirectory, structuralManifestPath } from "../src/structural-projection.js";
import { structuralPublicationHeader } from "../src/structural-publication-ownership.js";
import type { KeyedPreparationProjection, PreparationCacheName } from "../src/types.js";

const run = promisify(execFile);
const projectId = "prj_patchedcorpus";
const runtime = "docs/specifications/runtime.md";
const code = "src/clock.ts";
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

async function put(root: string, path: string, text: string) {
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), text);
}

async function commit(root: string, message: string) {
  const identity = ["-c", "user.name=test", "-c", "user.email=test@example.invalid"];
  await run("git", ["add", "-A"], { cwd: root });
  await run("git", [...identity, "commit", "-q", "--no-verify", "-m", message], { cwd: root });
}

/** A repository with registered documents, one no concept file registers, code, and a commit. */
async function repository(options: { git?: boolean } = {}) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-patched-corpus-"));
  roots.push(root);
  if (options.git === true) await run("git", ["init", "-q"], { cwd: root });
  await applyInitPlan(await createInitPlan({ root, projectId }));
  await put(root, "README.md", "# Repository\n\nOchrepatch readiness.\n");
  await put(root, runtime, "# Runtime\n\nKeep ochrepatch observable.\n\n## Limits\n\nNone.\n");
  await put(root, code, "export function tick(): number {\n  return 1;\n}\n");
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root }),
    new Date("2026-12-01T00:00:00Z"),
    () => undefined,
  );
  await put(root, "docs/specifications/derived.md", "# Derived\n\nOchrepatch unregistered.\n");
  if (options.git === true) await commit(root, "test: first");
  return root;
}

const queries = ["ochrepatch", "runtime observable", "knowledge index", "clock tick"];

async function answers(root: string, preparationCache: "reuse" | "disabled") {
  const index = await RepositoryKnowledgeQueryIndex.prepare({
    repositoryRoot: root,
    preparationCache,
  });
  return queries.map((query) => index.query({ query, limit: 50 }));
}

/**
 * Prepares with reuse and reports how many times it scanned the repository, beside the answers a
 * preparation without any cache gives. The answers name the snapshot and the impact report.
 */
async function prepared(root: string) {
  return { ...(await reused(root)), expected: await answers(root, "disabled") };
}

/** The answers of one preparation with reuse, and how many times it scanned the repository. */
async function reused(root: string) {
  const scan = vi.spyOn(scanner, "scanRepositoryKnowledgeFingerprinted");
  scan.mockClear();
  const results = await answers(root, "reuse");
  const scans = scan.mock.calls.length;
  scan.mockRestore();
  return { results, scans };
}

/** Each freshness the answers give the generated index, once; it alone cites no unit. */
function indexFreshness({ results }: Awaited<ReturnType<typeof reused>>) {
  return [
    ...new Set(
      results
        .flatMap(({ hits }) => hits)
        .filter(({ path }) => path === "docs/knowledge/index.md")
        .map(({ freshness }) => freshness),
    ),
  ];
}

/** Code files no document names, one export each. */
async function many(root: string, count: number) {
  const paths = Array.from({ length: count }, (_, index) => `src/many/file-${index}.ts`);
  for (const path of paths) await put(root, path, "export const ochrepatch = 1;\n");
  return paths;
}

/** Stops a preparation as a deadline does while it reads its `count`th file; the paths it read. */
async function stoppedAfter(root: string, count: number): Promise<string[]> {
  const controller = new AbortController();
  const paths: string[] = [];
  const read = fileSource.readRepositoryFile;
  const reads = vi.spyOn(fileSource, "readRepositoryFile").mockImplementation(async (...args) => {
    paths.push(args[1].path);
    if (paths.length === count) controller.abort();
    return read(...args);
  });
  await expect(
    RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root, signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  reads.mockRestore();
  return paths;
}

/** The files whose readings stopped patches left for the next one. */
async function leftReadings(root: string): Promise<string[]> {
  const stored = await new PreparationCacheStore(root, () => Date.now()).read("patch-readings");
  return [...(stored?.entries ?? [])].map(([key]) => key.split("\0")[0]!);
}

/** The stored scan index beside the one a scan of the repository as it is now makes. */
async function indexes(root: string) {
  const scan = await scanner.scanRepositoryKnowledge({
    repositoryRoot: root,
    projectId,
    policy: await loadRepositoryKnowledgePolicy(root),
    generatedPaths: await generatedKnowledgePaths(root),
  });
  const index = KeptScanIndex.of(scan)!;
  const plain = (projection: KeyedPreparationProjection | null) => ({
    snapshotId: KeptScanIndex.restored(projection, scan.snapshotId)?.snapshotId,
    header: projection?.header,
    entries: [...(projection?.entries ?? [])]
      .sort(([left], [right]) => (left < right ? -1 : 1))
      // A stored column comes back as another typed array over the same bytes.
      .map(([key, group]) => [key, deserialize(serialize(group))]),
  });
  return {
    stored: plain(await new PreparationCacheStore(root, () => Date.now()).read("scan-index")),
    scanned: plain(index.projection()),
  };
}

/** Sets the policy's text budget to what the repository holds now and `spare` bytes more. */
async function budget(root: string, spare: number) {
  const policy = resolve(root, ".lervo/knowledge/policy.yaml");
  const text = await readFile(policy, "utf8");
  const { sources } = await scanner.scanRepositoryKnowledge({
    repositoryRoot: root,
    projectId,
    policy: await loadRepositoryKnowledgePolicy(root),
    generatedPaths: await generatedKnowledgePaths(root),
  });
  const held = sources
    .filter(({ status, contentHash }) => status === "included" && contentHash !== null)
    .reduce((total, { byteCount }) => total + byteCount, 0);
  await writeFile(policy, text.replace(/maxTotalBytes: \d+/u, `maxTotalBytes: ${held + spare}`));
}

async function edit(root: string, path: string, change: (text: string) => string) {
  const file = resolve(root, path);
  await writeFile(file, change(await readFile(file, "utf8")));
}

describe("patched corpus (ADR-0990)", () => {
  it.each([
    {
      change: "a registered document",
      apply: (root: string) => appendFile(resolve(root, runtime), "\nOchrepatch moved.\n"),
    },
    {
      change: "a registered document that gains sections and a new title",
      apply: (root: string) =>
        edit(root, runtime, (text) => `${text.replace("# Runtime", "# Engine")}\n## A\n\n## B\n`),
    },
    {
      change: "a registered document that loses sections",
      apply: (root: string) => put(root, runtime, "Ochrepatch only.\n"),
    },
    {
      change: "a document emptied of its text",
      apply: (root: string) => put(root, "README.md", ""),
    },
    {
      change: "a document no concept file registers",
      apply: (root: string) =>
        edit(root, "docs/specifications/derived.md", (text) =>
          text.replace("# Derived", "# Ochrepatch deduced"),
        ),
    },
    {
      change: "a code file",
      apply: (root: string) =>
        appendFile(resolve(root, code), "\nexport function tock(): number {\n  return 2;\n}\n"),
    },
    {
      change: "several files at once",
      apply: async (root: string) => {
        await appendFile(resolve(root, "README.md"), "\nOchrepatch again.\n");
        await appendFile(resolve(root, runtime), "\n## Later\n\nOchrepatch.\n");
        await put(root, code, "export const nothing = 0;\n");
      },
    },
    {
      change: "a file whose stamp moved and whose bytes did not",
      apply: (root: string) => utimes(resolve(root, runtime), new Date(0), new Date(0)),
    },
  ])("answers as a full preparation after $change, without a scan", async ({ apply }) => {
    const root = await repository();
    pastRacyWindow();
    expect((await prepared(root)).scans).toBe(1);
    await apply(root);
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(0);
    expect(after.results).toEqual(after.expected);
    const { stored, scanned } = await indexes(root);
    expect(stored).toEqual(scanned);
    const again = await prepared(root);
    expect(again.scans).toBe(0);
    expect(again.results).toEqual(after.expected);
  });

  it("patches what it patched before, edit after edit", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    // The registered document's own text comes back last, and with it what its concept cites.
    const original = await readFile(resolve(root, runtime), "utf8");
    for (const text of ["# One\n\nOchrepatch.\n", "# Two\n\n## Two\n\n## Three\n", original]) {
      await put(root, runtime, text);
      pastRacyWindow();
      const after = await prepared(root);
      expect(after.scans).toBe(0);
      expect(after.results).toEqual(after.expected);
    }
    const { stored, scanned } = await indexes(root);
    expect(stored).toEqual(scanned);
  });

  // ADR-1014: the header takes a page out of the scan, which a patch of one source cannot do.
  it("scans again when a document under the publication root gains or loses the header", async () => {
    const root = await repository();
    const page = "docs/knowledge/own.md";
    await put(root, page, "# Own\n\nOchrepatch by hand.\n");
    pastRacyWindow();
    await prepared(root);
    for (const text of [
      `${structuralPublicationHeader}\n# Own\n\nOchrepatch.\n`,
      "# Own\n\nOchrepatch by hand again.\n",
    ]) {
      await put(root, page, text);
      pastRacyWindow();
      const after = await prepared(root);
      expect(after.scans).toBe(1);
      expect(after.results).toEqual(after.expected);
    }
  });

  it("follows a commit that moves the revision and changes no file", async () => {
    const root = await repository({ git: true });
    pastRacyWindow();
    await prepared(root);
    await appendFile(resolve(root, runtime), "\nOchrepatch committed.\n");
    pastRacyWindow();
    expect((await prepared(root)).scans).toBe(0);
    await commit(root, "test: second");
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(0);
    expect(after.results).toEqual(after.expected);
    const { stored, scanned } = await indexes(root);
    expect(stored).toEqual(scanned);
  });

  it("judges again a document that did not move but whose claim cites an edited file", async () => {
    const root = await repository();
    const scan = await scanner.scanRepositoryKnowledge({
      repositoryRoot: root,
      projectId,
      policy: await loadRepositoryKnowledgePolicy(root),
      generatedPaths: await generatedKnowledgePaths(root),
    });
    const source = scan.sources.find(({ path }) => path === code)!;
    const unit = scan.units.find(
      ({ sourceId, unitKind }) => sourceId === source.sourceId && unitKind === "file",
    )!;
    const readme = (await answers(root, "disabled"))[0]!.hits.find(
      ({ path }) => path === "README.md",
    )!;
    vi.spyOn(storeReader, "loadStoredClaims").mockResolvedValue([
      {
        file: ".lervo/knowledge/claims/claim_cited.json",
        value: {
          claimId: "claim_cited",
          conceptId: readme.conceptId,
          evidenceUnitVersionIds: [unit.unitVersionId],
          evidenceUnitIds: [unit.unitId],
        } as StoredClaim,
      },
    ]);
    const freshness = (results: Awaited<ReturnType<typeof answers>>) =>
      results[0]!.hits.find(({ path }) => path === "README.md")?.freshness;
    pastRacyWindow();
    expect(freshness((await prepared(root)).results)).toBe("current");
    const original = await readFile(resolve(root, code), "utf8");
    await appendFile(resolve(root, code), "\n// moved\n");
    pastRacyWindow();
    const moved = await prepared(root);
    expect(moved.scans).toBe(0);
    expect(freshness(moved.results)).not.toBe("current");
    expect(moved.results).toEqual(moved.expected);
    await writeFile(resolve(root, code), original);
    pastRacyWindow();
    const restored = await prepared(root);
    expect(restored.scans).toBe(0);
    expect(freshness(restored.results)).toBe("current");
    expect(restored.results).toEqual(restored.expected);
  });

  it("keeps the corpus it patched when the edit is too recent for its stamp to vouch for", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    const file = resolve(root, runtime);
    await appendFile(file, "\nOchrepatch racy.\n");
    const { ctimeNs } = await stat(file, { bigint: true });
    vi.setSystemTime(Number(ctimeNs / 1_000_000n) + 1_999);
    const racy = await prepared(root);
    expect(racy.scans).toBe(0);
    expect(racy.results).toEqual(racy.expected);
    // The same size and stamp may hide other bytes, so nothing of this reading was kept.
    const names: PreparationCacheName[] = [];
    const store = PreparationCacheStore.prototype as unknown as {
      writeOne(name: PreparationCacheName, projection: unknown): Promise<unknown>;
    };
    const writeOne = store.writeOne;
    vi.spyOn(store, "writeOne").mockImplementation(function (this: unknown, name, projection) {
      names.push(name);
      return writeOne.call(this, name, projection);
    });
    await answers(root, "reuse");
    expect(names.filter((name) => name !== "ranker")).toEqual([]);
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(0);
    expect(after.results).toEqual(after.expected);
    expect(names).toContain("corpus-witness");
  });

  it.each([
    {
      change: "a new file",
      apply: (root: string) => put(root, "docs/specifications/new.md", "# New\n\nOchrepatch.\n"),
    },
    {
      change: "a removed file",
      apply: (root: string) => rm(resolve(root, runtime)),
    },
    {
      change: "a renamed file",
      apply: (root: string) =>
        rename(resolve(root, runtime), resolve(root, "docs/specifications/engine.md")),
    },
    {
      change: "a file that grew past the policy's byte limit",
      apply: (root: string) => put(root, runtime, `# Runtime\n\n${"ochrepatch ".repeat(100_000)}`),
    },
    {
      change: "a file that is no longer text",
      apply: (root: string) =>
        writeFile(resolve(root, runtime), Buffer.from([0x23, 0x00, 0xff, 0xfe, 0x00])),
    },
    {
      change: "a lost scan index",
      apply: async (root: string) => {
        await appendFile(resolve(root, runtime), "\nOchrepatch.\n");
        await rm(
          resolve(root, ".lervo/state/knowledge/indexes/query-preparation/scan-index.cache"),
        );
      },
    },
  ])("prepares from the whole repository after $change", async ({ apply }) => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    await apply(root);
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(1);
    expect(after.results).toEqual(after.expected);
  });

  it("patches an edit of 1,000 files without a scan", async () => {
    const root = await repository();
    const paths = await many(root, 1_000);
    pastRacyWindow();
    await answers(root, "reuse");
    for (const path of paths) await put(root, path, "export const ochrepatch = 22;\n");
    pastRacyWindow();
    const { results, scans, expected } = await prepared(root);
    expect(scans).toBe(0);
    expect(results).toEqual(expected);
  });

  it("reads no edited file for the patch when one of them was already left out of the scan", async () => {
    const root = await repository();
    const paths = await many(root, 5);
    // Its name alone keeps it from being read, and the patch meets it after the other files.
    const excluded = "src/many/z-credential.ts";
    await put(root, excluded, "export const kept = 1;\n");
    pastRacyWindow();
    await answers(root, "reuse");
    for (const path of paths) await put(root, path, "export const ochrepatch = 22;\n");
    await put(root, excluded, "export const kept = 22;\n");
    pastRacyWindow();
    const events: string[] = [];
    const { readRepositoryFile } = fileSource;
    const { scanRepositoryKnowledgeFingerprinted } = scanner;
    vi.spyOn(fileSource, "readRepositoryFile").mockImplementation((...args) => {
      events.push(args[1].path);
      return readRepositoryFile(...args);
    });
    vi.spyOn(scanner, "scanRepositoryKnowledgeFingerprinted").mockImplementation((...args) => {
      events.push("scan");
      return scanRepositoryKnowledgeFingerprinted(...args);
    });
    const results = await answers(root, "reuse");
    expect(events[0]).toBe("scan");
    expect(events.slice(1).sort()).toEqual([...paths].sort());
    vi.restoreAllMocks();
    expect(results).toEqual(await answers(root, "disabled"));
  });

  it("reads each edited file once across queries that stop, and leaves nothing of them after", async () => {
    const root = await repository();
    const paths = await many(root, 5);
    pastRacyWindow();
    await answers(root, "reuse");
    for (const path of paths) await put(root, path, "export const ochrepatch = 22;\n");
    pastRacyWindow();
    const read: string[] = [];
    for (let stop = 0; stop < 2; stop++) read.push(...(await stoppedAfter(root, 2)));
    expect(read).toHaveLength(4);
    expect((await leftReadings(root)).sort()).toEqual([...read].sort());
    const reads = vi.spyOn(fileSource, "readRepositoryFile");
    const { results, scans } = await reused(root);
    read.push(...reads.mock.calls.map(([, source]) => source.path));
    reads.mockRestore();
    expect(scans).toBe(0);
    expect([...read].sort()).toEqual([...paths].sort());
    expect(await leftReadings(root)).toEqual([]);
    expect(results).toEqual(await answers(root, "disabled"));
  });

  it("keeps what a patch finished when a later stage is stopped", async () => {
    const root = await repository();
    pastRacyWindow();
    await answers(root, "reuse");
    for (const path of [runtime, code]) await edit(root, path, (text) => `${text}\n// Moved.\n`);
    pastRacyWindow();
    const controller = new AbortController();
    await expect(
      RepositoryKnowledgeQueryIndex.prepare({
        repositoryRoot: root,
        signal: controller.signal,
        ranker: {
          prepare: () => {
            controller.abort();
            return { rank: () => [] } as never;
          },
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect((await leftReadings(root)).sort()).toEqual([runtime, code].sort());
    const reads = vi.spyOn(fileSource, "readRepositoryFile");
    const { results, scans } = await reused(root);
    expect(reads).not.toHaveBeenCalled();
    reads.mockRestore();
    expect(scans).toBe(0);
    expect(results).toEqual(await answers(root, "disabled"));
  });

  it("reads a finished file again once it was edited after the stop", async () => {
    const root = await repository();
    pastRacyWindow();
    await answers(root, "reuse");
    await appendFile(resolve(root, runtime), "\nOchrepatch first.\n");
    await edit(root, code, (text) => `${text}\n// Moved.\n`);
    pastRacyWindow();
    await stoppedAfter(root, 2);
    expect(await leftReadings(root)).toHaveLength(2);
    await appendFile(resolve(root, runtime), "\nOchrepatch second.\n");
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(0);
    expect(after.results).toEqual(after.expected);
  });

  it("keeps no reading of a file too recent for its stamp to vouch for", async () => {
    const root = await repository();
    pastRacyWindow();
    await answers(root, "reuse");
    const file = resolve(root, runtime);
    await appendFile(file, "\nOchrepatch racy.\n");
    const { ctimeNs } = await stat(file, { bigint: true });
    vi.setSystemTime(Number(ctimeNs / 1_000_000n) + 1_999);
    expect(await stoppedAfter(root, 1)).toEqual([runtime]);
    expect(await leftReadings(root)).toEqual([]);
  });

  it.each([
    {
      left: "by another build",
      header: (header: object) => ({ ...header, build: "other" }),
      entry: (entry: unknown) => entry,
    },
    {
      left: "under other inputs",
      header: (header: object) => ({ ...header, inputs: "other" }),
      entry: (entry: unknown) => entry,
    },
    {
      left: "in another schema",
      header: (header: object) => ({ ...header, schemaVersion: 0 }),
      entry: (entry: unknown) => entry,
    },
    {
      left: "with a damaged hash",
      header: (header: object) => header,
      entry: (entry: unknown) => (entry as unknown[]).with(1, "sha256:short"),
    },
    {
      left: "with damaged units",
      header: (header: object) => header,
      entry: (entry: unknown) => (entry as unknown[]).with(3, []),
    },
  ])("reads again what a stopped patch left $left", async ({ header, entry }) => {
    const root = await repository();
    pastRacyWindow();
    await answers(root, "reuse");
    for (const path of [runtime, code]) await edit(root, path, (text) => `${text}\n// Moved.\n`);
    pastRacyWindow();
    await stoppedAfter(root, 2);
    const cache = new PreparationCacheStore(root, () => Date.now());
    const stored = (await cache.read("patch-readings"))!;
    const [first, ...rest] = [...stored.entries];
    // A write keeps a shard whose keys did not move, so the readings go away before others come.
    await cache.write([["patch-readings", { header: stored.header, entries: [] }]]);
    await cache.read("patch-readings");
    await cache.write([
      [
        "patch-readings",
        {
          header: header(stored.header as object),
          entries: [[first![0], entry(first![1])], ...rest],
        },
      ],
    ]);
    const reads = vi.spyOn(fileSource, "readRepositoryFile");
    const { results, scans } = await reused(root);
    expect(scans).toBe(0);
    expect(reads).toHaveBeenCalledTimes(2);
    reads.mockRestore();
    expect(results).toEqual(await answers(root, "disabled"));
  });

  it("scans when an edit makes a recorded entrypoint the repository's, and back (ADR-0975)", async () => {
    const root = await repository();
    const recorded = await readFile(resolve(root, "README.md"), "utf8");
    await edit(root, structuralManifestPath, (text) => {
      const manifest = JSON.parse(text) as { outputs: { path: string; contentHash: string }[] };
      const output = { path: "README.md", contentHash: sha256(Buffer.from(recorded)) };
      return JSON.stringify({ ...manifest, outputs: [...manifest.outputs, output] });
    });
    expect((await generatedKnowledgePaths(root)).has("README.md")).toBe(true);
    pastRacyWindow();
    await prepared(root);
    for (const { text, generated } of [
      { text: `${recorded}\nOchrepatch by hand.\n`, generated: false },
      { text: recorded, generated: true },
    ]) {
      await put(root, "README.md", text);
      pastRacyWindow();
      expect((await generatedKnowledgePaths(root)).has("README.md")).toBe(generated);
      const after = await prepared(root);
      expect(after.scans).toBe(1);
      expect(after.results).toEqual(after.expected);
    }
  });

  it("scans once a file that was not text becomes text", async () => {
    const root = await repository();
    await writeFile(resolve(root, runtime), Buffer.from([0x23, 0x00, 0xff, 0xfe, 0x00]));
    pastRacyWindow();
    await prepared(root);
    await put(root, runtime, "# Runtime\n\nOchrepatch is text.\n");
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(1);
    expect(after.results).toEqual(after.expected);
  });

  it("scans when the edit takes the text over the policy's total", async () => {
    const root = await repository();
    await budget(root, 200);
    pastRacyWindow();
    expect((await prepared(root)).results[0]!.coverage).toBe("complete");
    await appendFile(resolve(root, runtime), "x".repeat(1_000));
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(1);
    expect(after.results).toEqual(after.expected);
  });

  it("scans when a file changes again while the patch reads it", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    await appendFile(resolve(root, runtime), "\nOchrepatch first.\n");
    pastRacyWindow();
    const read = fileSource.readRepositoryFile;
    vi.spyOn(fileSource, "readRepositoryFile").mockImplementationOnce(async (...input) => {
      await appendFile(resolve(root, runtime), "\nOchrepatch second.\n");
      return read(...input);
    });
    const after = await prepared(root);
    expect(after.scans).toBe(1);
    expect(after.results).toEqual(after.expected);
  });

  it("scans when a file goes away while the patch reads it", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    await appendFile(resolve(root, runtime), "\nOchrepatch.\n");
    pastRacyWindow();
    vi.spyOn(fileSource, "readRepositoryFile").mockRejectedValueOnce(
      Object.assign(new Error("gone"), { code: "ENOENT" }),
    );
    const after = await prepared(root);
    expect(after.scans).toBe(1);
    expect(after.results).toEqual(after.expected);
  });

  it("reports a defect of the patch instead of hiding it behind a full preparation", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    await appendFile(resolve(root, runtime), "\nOchrepatch.\n");
    pastRacyWindow();
    vi.spyOn(KeptScanIndex, "restored").mockImplementation(() => {
      throw new TypeError("patch defect");
    });
    await expect(answers(root, "reuse")).rejects.toThrow("patch defect");
  });

  it("judges the generated index against the publication the edit makes", async () => {
    const root = await repository();
    // The one document the migration did not see; without it the index is current.
    await rm(resolve(root, "docs/specifications/derived.md"));
    pastRacyWindow();
    const before = await prepared(root);
    await appendFile(resolve(root, runtime), "\nOchrepatch moved.\n");
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(0);
    expect(after.results).toEqual(after.expected);
    expect([before, after].flatMap(indexFreshness)).toEqual(["current", "stale"]);
  });

  // Bundles compiled before scheme 2 name no scheme and hold the id of scheme 1.
  it.each([
    { bundle: "of scheme 1", scheme: "", freshness: ["current", "stale"] },
    {
      bundle: "of an unknown scheme",
      scheme: "sourceSnapshotScheme: 3\n",
      freshness: ["stale", "stale"],
    },
  ])("judges a stored bundle $bundle as a full preparation does", async ({ scheme, freshness }) => {
    const root = await repository();
    await rm(resolve(root, "docs/specifications/derived.md"));
    const scan = await scanner.scanRepositoryKnowledge({
      repositoryRoot: root,
      projectId,
      policy: await loadRepositoryKnowledgePolicy(root),
      generatedPaths: await generatedKnowledgePaths(root),
    });
    const names = await readdir(resolve(root, structuralBundleDirectory), { recursive: true });
    const bundle = names.find((name) => name.endsWith(".yaml"));
    await edit(root, `${structuralBundleDirectory}/${bundle!}`, (text) =>
      text
        .replace(
          /^sourceSnapshotId: .*$/mu,
          `sourceSnapshotId: ${legacyPublicationSnapshotId(scan)}`,
        )
        .replace(/^sourceSnapshotScheme: 2\n/mu, scheme),
    );
    pastRacyWindow();
    const before = await prepared(root);
    await edit(root, runtime, (text) => `${text}\nOchrepatch moved.\n`);
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(0);
    expect(after.results).toEqual(after.expected);
    expect([before, after].flatMap(indexFreshness)).toEqual(freshness);
  });

  it("scans after an edit while the text is over the policy's total", async () => {
    const root = await repository();
    await budget(root, -200);
    pastRacyWindow();
    await prepared(root);
    await edit(root, runtime, (text) => text.replace("None.", "Few."));
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(1);
    expect(after.results).toEqual(after.expected);
  });

  it("scans when an edit brings the text back under the policy's total", async () => {
    const root = await repository();
    const extra = "y".repeat(400);
    await appendFile(resolve(root, runtime), extra);
    await budget(root, -200);
    pastRacyWindow();
    await prepared(root);
    await edit(root, runtime, (text) => text.replace(extra, ""));
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(1);
    expect(after.results).toEqual(after.expected);
  });

  it("scans when the stored index is of an earlier scan than the corpus", async () => {
    const root = await repository();
    const index = resolve(
      root,
      ".lervo/state/knowledge/indexes/query-preparation/scan-index.cache",
    );
    pastRacyWindow();
    await prepared(root);
    const earlier = await readFile(index);
    await appendFile(resolve(root, runtime), "\nOchrepatch first.\n");
    pastRacyWindow();
    await prepared(root);
    await writeFile(index, earlier);
    await appendFile(resolve(root, code), "\n// ochrepatch second\n");
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(1);
    expect(after.results).toEqual(after.expected);
  });

  it("scans when a file changes between its scan and the reading of its publication", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    await appendFile(resolve(root, runtime), "\nOchrepatch first.\n");
    pastRacyWindow();
    const read = queryPublications.readKnowledgeQueryPublications;
    vi.spyOn(queryPublications, "readKnowledgeQueryPublications").mockImplementationOnce(
      async (...input) => {
        await appendFile(resolve(root, runtime), "\nOchrepatch second.\n");
        return read(...input);
      },
    );
    const after = await prepared(root);
    expect(after.scans).toBe(1);
    expect(after.results).toEqual(after.expected);
  });

  it("scans when a file changes again at the same size while the patch reads it", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    await appendFile(resolve(root, runtime), "\nOchrepatch first.\n");
    pastRacyWindow();
    const read = fileSource.readRepositoryFile;
    vi.spyOn(fileSource, "readRepositoryFile").mockImplementationOnce(async (...input) => {
      await edit(root, runtime, (text) => text.replace("patch first", "patch FIRST"));
      return read(...input);
    });
    const after = await prepared(root);
    expect(after.scans).toBe(1);
    expect(after.results).toEqual(after.expected);
  });

  it("scans when a file of a verified skill package was written again", async () => {
    const root = await repository();
    const uri = ".agents/skills/repository-testing";
    await put(root, `${uri}/SKILL.md`, "# Repository testing\n\nRun the ochrepatch checks.\n");
    const manifest: SkillManifest = {
      schemaVersion: 1,
      skillId: "repository/testing",
      version: "1.2.3",
      contentHash: await hashSkillPackage(resolve(root, uri)),
      source: { kind: "project", uri, publisher: { id: "fixture", name: "Fixture" } },
      supportedRoles: ["developer"],
      compatibility: {
        providers: { mode: "any" },
        minimumRuntimeVersion: "0.1.0",
        platforms: [process.platform as "darwin" | "linux" | "win32"],
        requiredTools: [],
        unknownIsCompatible: false,
      },
      requiredCapabilities: ["filesystem.read"],
      contracts: {
        inputSchemaRef: "lervo-schema://skill/input/v1",
        outputSchemaRef: "lervo-schema://skill/output/v1",
      },
      trust: { level: "untrusted", signatureStatus: "unsigned" },
      enabledScope: { kind: "user" },
      pinned: false,
    };
    await put(root, `${uri}/lervo-skill.json`, `${JSON.stringify(manifest)}\n`);
    pastRacyWindow();
    await prepared(root);
    // The bytes are the ones the manifest binds; only the file's stamp moved.
    await edit(root, `${uri}/SKILL.md`, (text) => text);
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(1);
    expect(after.results).toEqual(after.expected);
  });

  describe("a document that was moved", () => {
    const from = "docs/specifications/before-the-move.md";
    const moved = "# Runtime\n\nThe ochrepatch text as it was moved.\n";

    /** Records that `runtime` came from `from` with the text `moved`, extracted as `unitIds`. */
    async function movedRepository(unitIds: string[]) {
      const root = await repository();
      const lineage = createDocumentMoveLineage({
        projectId,
        operationId: stableId("kdocop", { from }),
        fromPath: from,
        toPath: runtime,
        identityPath: from,
        sourceId: stableId("src", { projectId, path: from }),
        sourceContentHash: sha256(moved),
        sourceUnitIds: unitIds,
      });
      await put(root, lineage.file, lineage.content);
      pastRacyWindow();
      await prepared(root);
      return root;
    }

    it("keeps the identity it had before the move", async () => {
      const root = await movedRepository(["unit_moved"]);
      await appendFile(resolve(root, runtime), "\nOchrepatch edited.\n");
      pastRacyWindow();
      const after = await prepared(root);
      expect(after.scans).toBe(0);
      expect(after.results).toEqual(after.expected);
      const { stored, scanned } = await indexes(root);
      expect(stored).toEqual(scanned);
    });

    it("refuses the moved text when its units are not the ones the move bound", async () => {
      const root = await movedRepository(["unit_moved"]);
      await put(root, runtime, moved);
      pastRacyWindow();
      const refusal = { code: "knowledge_source_unsafe" };
      await expect(answers(root, "disabled")).rejects.toMatchObject(refusal);
      await expect(answers(root, "reuse")).rejects.toMatchObject(refusal);
    });
  });
});
