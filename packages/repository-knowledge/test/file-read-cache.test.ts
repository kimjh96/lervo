import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RepositoryFileReadCache } from "../src/file-read-cache.js";
import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  RepositoryKnowledgeQueryIndex,
} from "../src/index.js";
import { preparationCachePath } from "../src/preparation-cache-file.js";
import { PreparationCacheStore } from "../src/preparation-cache-shards.js";
import { defaultRepositoryKnowledgePolicy } from "../src/policy.js";
import { readObservedSourceText, readRepositoryFile } from "../src/scanner-file-source.js";
import { scanRepositoryKnowledge } from "../src/scanner.js";
import { SourceUnitCache } from "../src/source-unit-cache.js";
import type {
  KeyedPreparationProjection,
  RepositoryKnowledgeScan,
  RepositorySourceUnitIdentity,
} from "../src/types.js";
import { scanWithUnitCache, unitIdentities } from "./source-unit-cache-scan.js";

vi.mock("../src/scanner-file-source.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/scanner-file-source.js")>();
  return {
    ...original,
    readRepositoryFile: vi.fn(original.readRepositoryFile),
    readObservedSourceText: vi.fn(original.readObservedSourceText),
  };
});

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.mocked(readRepositoryFile).mockClear();
  vi.mocked(readObservedSourceText).mockClear();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A clock past every fixture file's racy window, as a later query sees it. */
const later = () => Date.now() + 60_000;

async function fixture() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-file-reads-"));
  roots.push(root);
  await mkdir(resolve(root, "src"));
  const files: Record<string, string | Uint8Array> = {
    "README.md": "# 문서\n😀 text\n## Details\nmore\n",
    "src/main.ts": "export function answer(): number { return 42; }\n",
    "notes.txt": new Uint8Array([0x61, 0x00, 0x62]),
    "legacy.txt": new Uint8Array([0xc3, 0x28]),
    ".env": "secret bytes must never be read\n",
  };
  await Promise.all(
    Object.entries(files).map(([path, content]) => writeFile(resolve(root, path), content)),
  );
  return {
    repositoryRoot: root,
    projectId: "prj_filereads",
    policy: structuredClone(defaultRepositoryKnowledgePolicy),
    observeRevision: async () => ({
      status: "unavailable" as const,
      reason: "git_head_unavailable" as const,
    }),
  };
}

/** Writes the cache as one query process leaves it and loads it as the next process does. */
async function nextProcess(root: string, cache: RepositoryFileReadCache, now = later) {
  const store = new PreparationCacheStore(root, later);
  await store.read("file-reads");
  expect(await store.write([["file-reads", cache.snapshot()]])).toEqual([]);
  cache.release();
  return new RepositoryFileReadCache(
    await new PreparationCacheStore(root, later).read("file-reads"),
    now,
  );
}

/** A scan as identities and units see it: a deferred source names the same bytes as a held one. */
function withoutText(scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>) {
  return {
    ...scan,
    sources: scan.sources.map(({ content: _content, ...source }) => {
      if (source.contentRetention !== "deferred") return source;
      const { contentRetention: _deferred, ...held } = source;
      return held;
    }),
  };
}

function deferredPaths(scan: RepositoryKnowledgeScan): string[] {
  return scan.sources
    .filter((source) => source.contentRetention === "deferred")
    .map((source) => source.path)
    .sort();
}

function storedPaths(snapshot: KeyedPreparationProjection | null): string[] | undefined {
  return snapshot?.entries.map(([key]) => key.split("\0")[0]!).sort();
}

describe("file readings reused across processes", () => {
  it("does not reread an unchanged file in the next process and scans exactly as a full read", async () => {
    const input = await fixture();
    const full = await scanRepositoryKnowledge(input);
    const first = new RepositoryFileReadCache(null, later);
    expect(await scanRepositoryKnowledge({ ...input, fileReadCache: first })).toEqual(full);
    expect(first.statistics).toEqual({ reused: 0, read: 4 });
    expect(vi.mocked(readRepositoryFile)).toHaveBeenCalledTimes(4);
    const second = await nextProcess(input.repositoryRoot, first);
    vi.mocked(readRepositoryFile).mockClear();
    const reused = await scanRepositoryKnowledge({ ...input, fileReadCache: second });
    expect(withoutText(reused)).toEqual(withoutText(full));
    expect(reused.snapshotId).toBe(full.snapshotId);
    expect(reused.contentSnapshotId).toBe(full.contentSnapshotId);
    // Reused text sources keep their text on disk; without a unit cache, extraction reads it.
    expect(deferredPaths(reused)).toEqual(["README.md", "src/main.ts"]);
    expect(reused.sources.some((source) => source.content !== undefined)).toBe(false);
    expect(vi.mocked(readRepositoryFile)).not.toHaveBeenCalled();
    expect(
      vi
        .mocked(readObservedSourceText)
        .mock.calls.map((call) => call[1].path)
        .sort(),
    ).toEqual(["README.md", "src/main.ts"]);
    expect(second.statistics).toEqual({ reused: 4, read: 0 });
    expect(second.snapshot()).toBeNull();
  });

  it("reads the unchanged files whose text the caller asked for, and stores nothing new", async () => {
    const input = await fixture();
    const full = await scanRepositoryKnowledge(input);
    const first = new RepositoryFileReadCache(null, later);
    await scanRepositoryKnowledge({ ...input, fileReadCache: first });
    const store = new PreparationCacheStore(input.repositoryRoot, later);
    await store.read("file-reads");
    await store.write([["file-reads", first.snapshot()]]);
    const holding = new RepositoryFileReadCache(
      await new PreparationCacheStore(input.repositoryRoot, later).read("file-reads"),
      later,
      (path) => path.endsWith(".md"),
    );
    vi.mocked(readRepositoryFile).mockClear();
    const scan = await scanRepositoryKnowledge({ ...input, fileReadCache: holding });
    expect(vi.mocked(readRepositoryFile)).toHaveBeenCalledTimes(1);
    expect(deferredPaths(scan)).toEqual(["src/main.ts"]);
    const text = (from: RepositoryKnowledgeScan) =>
      from.sources.find(({ path }) => path === "README.md");
    expect(text(scan)).toEqual(text(full));
    expect(holding.snapshot()).toBeNull();
  });

  it("reads no text at all when the unit cache also holds every unchanged source", async () => {
    const input = await fixture();
    const full = await scanRepositoryKnowledge(input);
    const units = new SourceUnitCache();
    const first = new RepositoryFileReadCache(null, later);
    await scanWithUnitCache({ ...input, fileReadCache: first }, units);
    const second = await nextProcess(input.repositoryRoot, first);
    vi.mocked(readRepositoryFile).mockClear();
    const reused = await scanWithUnitCache(
      { ...input, fileReadCache: second },
      new SourceUnitCache(units.snapshot()),
    );
    expect(withoutText(unitIdentities(reused))).toEqual(withoutText(unitIdentities(full)));
    expect(vi.mocked(readRepositoryFile)).not.toHaveBeenCalled();
    expect(vi.mocked(readObservedSourceText)).not.toHaveBeenCalled();
  });

  it("spends the retained-text budget on a deferred source as on a held one", async () => {
    const input = await fixture();
    const readme = Buffer.byteLength("# 문서\n😀 text\n## Details\nmore\n");
    const main = Buffer.byteLength("export function answer(): number { return 42; }\n");
    // Either file fits alone; src/main.ts, later in retention order, fits only if README.md's
    // text spent nothing.
    input.policy.limits = { ...input.policy.limits, maxTotalBytes: readme + main - 1 };
    const full = await scanRepositoryKnowledge(input);
    expect(
      full.sources
        .filter((source) => source.contentRetention === "observed_only")
        .map((source) => source.path),
    ).toEqual(["src/main.ts"]);
    const first = new RepositoryFileReadCache(null, later);
    await scanRepositoryKnowledge({ ...input, fileReadCache: first });
    const reused = await scanRepositoryKnowledge({
      ...input,
      fileReadCache: await nextProcess(input.repositoryRoot, first),
    });
    expect(withoutText(reused)).toEqual(withoutText(full));
    expect(deferredPaths(reused)).toEqual(["README.md"]);
  });

  it("forgets a verdict whose bytes no longer match and reads the file afresh", async () => {
    const input = await fixture();
    const full = await scanRepositoryKnowledge(input);
    const first = new RepositoryFileReadCache(null, later);
    await scanRepositoryKnowledge({ ...input, fileReadCache: first });
    const snapshot = first.snapshot()!;
    // A stamp that kept an edit: the stored hash names other bytes than the file holds.
    const wrong = `sha256:${"0".repeat(64)}`;
    const cache = new RepositoryFileReadCache(
      {
        ...snapshot,
        entries: snapshot.entries.map(([key, value]) =>
          key.startsWith("src/main.ts\0")
            ? [key, [...(value as unknown[]).slice(0, 1), wrong, ...(value as unknown[]).slice(2)]]
            : [key, value],
        ),
      },
      later,
    );
    expect(withoutText(await scanRepositoryKnowledge({ ...input, fileReadCache: cache }))).toEqual(
      withoutText(full),
    );
    expect(cache.statistics).toEqual({ reused: 3, read: 1 });
    expect(
      (
        cache.snapshot()!.entries.find(([key]) => key.startsWith("src/main.ts\0"))![1] as unknown[]
      )[1],
    ).toBe(full.sources.find((source) => source.path === "src/main.ts")!.contentHash);
  });

  it("rereads a same-size edit whose modification time was restored", async () => {
    const input = await fixture();
    const path = resolve(input.repositoryRoot, "src/main.ts");
    // Whole seconds restore exactly, so only the change time can tell the edit apart.
    const restored = Math.floor(Date.now() / 1000) - 3600;
    await utimes(path, restored, restored);
    const first = new RepositoryFileReadCache(null, later);
    await scanRepositoryKnowledge({ ...input, fileReadCache: first });
    const before = await stat(path, { bigint: true });
    await writeFile(path, "export function answer(): number { return 43; }\n");
    await utimes(path, restored, restored);
    const after = await stat(path, { bigint: true });
    expect([after.ino, after.size, after.mtimeNs]).toEqual([
      before.ino,
      before.size,
      before.mtimeNs,
    ]);
    const second = await nextProcess(input.repositoryRoot, first);
    expect(withoutText(await scanRepositoryKnowledge({ ...input, fileReadCache: second }))).toEqual(
      withoutText(await scanRepositoryKnowledge(input)),
    );
    expect(second.statistics).toEqual({ reused: 3, read: 1 });
  });

  it("keeps no reading of a file changed inside the racy window", async () => {
    const input = await fixture();
    const first = new RepositoryFileReadCache(null, Date.now);
    await scanRepositoryKnowledge({ ...input, fileReadCache: first });
    expect(first.statistics).toEqual({ reused: 0, read: 4 });
    const second = await nextProcess(input.repositoryRoot, first);
    await scanRepositoryKnowledge({ ...input, fileReadCache: second });
    expect(second.statistics).toEqual({ reused: 0, read: 4 });
  });

  it("forgets deleted files and reads new ones", async () => {
    const input = await fixture();
    const first = new RepositoryFileReadCache(null, later);
    await scanRepositoryKnowledge({ ...input, fileReadCache: first });
    await rm(resolve(input.repositoryRoot, "legacy.txt"));
    await writeFile(resolve(input.repositoryRoot, "src/extra.ts"), "export const extra = 1;\n");
    const second = await nextProcess(input.repositoryRoot, first);
    expect(withoutText(await scanRepositoryKnowledge({ ...input, fileReadCache: second }))).toEqual(
      withoutText(await scanRepositoryKnowledge(input)),
    );
    expect(second.statistics).toEqual({ reused: 3, read: 1 });
    expect(storedPaths(second.snapshot())).toEqual([
      "README.md",
      "notes.txt",
      "src/extra.ts",
      "src/main.ts",
    ]);
  });

  it("reads every file again when the stored cache is malformed or from another schema", async () => {
    const input = await fixture();
    const full = await scanRepositoryKnowledge(input);
    const first = new RepositoryFileReadCache(null, later);
    await scanRepositoryKnowledge({ ...input, fileReadCache: first });
    const snapshot = first.snapshot()!;
    const value = (index: number, replace: (value: unknown[]) => unknown[]) => ({
      ...snapshot,
      entries: snapshot.entries.map(([key, stored], at) =>
        at === index ? [key, replace(stored as unknown[])] : [key, stored],
      ),
    });
    const malformed = [
      { ...snapshot, header: { schemaVersion: 1 } },
      { ...snapshot, header: null },
      { ...snapshot, entries: "not entries" },
      { ...snapshot, entries: [...snapshot.entries, snapshot.entries[0]] },
      { ...snapshot, entries: [...snapshot.entries, null] },
      {
        ...snapshot,
        entries: snapshot.entries.map(([key, stored]) => [key.split("\0")[0], stored]),
      },
      value(0, ([byteCount, , ...rest]) => [byteCount, "sha256:short", ...rest]),
      value(0, ([byteCount, contentHash]) => [byteCount, contentHash, "unknown_reason"]),
      value(0, (stored) => stored.slice(0, 2)),
      value(0, (stored) => [...stored, false]),
      "garbage",
    ] as unknown as KeyedPreparationProjection[];
    for (const loaded of malformed) {
      const cache = new RepositoryFileReadCache(loaded, later);
      expect(await scanRepositoryKnowledge({ ...input, fileReadCache: cache })).toEqual(full);
      expect(cache.statistics).toEqual({ reused: 0, read: 4 });
      expect(cache.snapshot()?.entries).toHaveLength(4);
    }
  });

  it("rereads a file whose stored reading disagrees with its own stamp's size", async () => {
    const input = await fixture();
    const full = await scanRepositoryKnowledge(input);
    const first = new RepositoryFileReadCache(null, later);
    await scanRepositoryKnowledge({ ...input, fileReadCache: first });
    const snapshot = first.snapshot()!;
    const damaged: KeyedPreparationProjection = {
      ...snapshot,
      entries: snapshot.entries.map(([key, stored]): readonly [string, unknown] => {
        const [byteCount, ...rest] = stored as [number, ...unknown[]];
        return key.startsWith("src/main.ts\0") ? [key, [byteCount + 1, ...rest]] : [key, stored];
      }),
    };
    const cache = new RepositoryFileReadCache(damaged, later);
    expect(withoutText(await scanRepositoryKnowledge({ ...input, fileReadCache: cache }))).toEqual(
      withoutText(full),
    );
    expect(cache.statistics).toEqual({ reused: 3, read: 1 });
  });

  it("stores no text, and rewrites the cache when a file only leaves so its path leaves too", async () => {
    const input = await fixture();
    await writeFile(resolve(input.repositoryRoot, "settings.txt"), "TOKEN=cobalt-visible-secret\n");
    const first = new RepositoryFileReadCache(null, later);
    await scanRepositoryKnowledge({ ...input, fileReadCache: first });
    expect(storedPaths(first.snapshot())).toContain("settings.txt");
    // The secret candidate is never admitted, so nothing new is read: only an entry leaves.
    await rename(
      resolve(input.repositoryRoot, "settings.txt"),
      resolve(input.repositoryRoot, ".env.local"),
    );
    const second = await nextProcess(input.repositoryRoot, first);
    await scanRepositoryKnowledge({ ...input, fileReadCache: second });
    expect(second.statistics).toEqual({ reused: 4, read: 0 });
    const third = await nextProcess(input.repositoryRoot, second);
    third.release();
    const manifest = resolve(input.repositoryRoot, preparationCachePath("file-reads"));
    const shards = manifest.replace(/\.cache$/u, ".shards");
    const stored = [
      await readFile(manifest),
      ...(await Promise.all(
        (await readdir(shards)).map((name) => readFile(resolve(shards, name))),
      )),
    ];
    // The store is written by a later clock, so a shard the new manifest left behind is swept.
    expect(stored.some((bytes) => bytes.includes("settings.txt"))).toBe(false);
    expect(stored.some((bytes) => bytes.includes("cobalt-visible-secret"))).toBe(false);
    expect(stored.some((bytes) => bytes.includes("export function answer"))).toBe(false);
  });

  it("keeps only the last attempt's files when the same cache scans again", async () => {
    const input = await fixture();
    const cache = new RepositoryFileReadCache(null, later);
    await scanRepositoryKnowledge({ ...input, fileReadCache: cache });
    await rm(resolve(input.repositoryRoot, "legacy.txt"));
    await scanRepositoryKnowledge({ ...input, fileReadCache: cache });
    expect(storedPaths(cache.snapshot())).toEqual(["README.md", "notes.txt", "src/main.ts"]);
  });

  it("lets the next query's preparation reuse the readings an earlier one stored", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-file-reads-query-"));
    roots.push(root);
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_filereadsquery" }));
    await writeFile(resolve(root, "README.md"), "# Cobaltreads\n\nKeep cobaltreads reused.\n");
    await applyKnowledgeMigrationPlan(
      await createKnowledgeMigrationPlan({ repositoryRoot: root }),
      new Date(),
      () => undefined,
    );
    // Each query observes from a minute on, past every fixture file's racy window.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 60_000);
    await RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root });
    const firstReads = vi.mocked(readRepositoryFile).mock.calls.length;
    expect(firstReads).toBeGreaterThan(0);
    vi.mocked(readRepositoryFile).mockClear();
    vi.setSystemTime(Date.now() + 60_000);
    vi.mocked(readObservedSourceText).mockClear();
    await RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root });
    expect(vi.mocked(readRepositoryFile).mock.calls.map((call) => call[1].path)).toEqual([]);
    expect(vi.mocked(readObservedSourceText).mock.calls.map((call) => call[1].path)).toEqual([]);
  });
});

describe("file readings a stopped scan leaves", () => {
  it("leaves nothing to write when the attempt reused every reading", async () => {
    const input = await fixture();
    const first = new RepositoryFileReadCache(null, later);
    await scanRepositoryKnowledge({ ...input, fileReadCache: first });
    const second = await nextProcess(input.repositoryRoot, first);
    await scanRepositoryKnowledge({ ...input, fileReadCache: second });
    expect(second.statistics).toEqual({ reused: 4, read: 0 });
    expect(second.abandonedSnapshot()).toBeNull();
  });

  it("keeps the paths it did not reach and one reading for each path", async () => {
    const input = await fixture();
    const first = new RepositoryFileReadCache(null, later);
    await scanRepositoryKnowledge({ ...input, fileReadCache: first });
    await rm(resolve(input.repositoryRoot, "legacy.txt"));
    await writeFile(resolve(input.repositoryRoot, "README.md"), "# 문서\n\nA longer edit.\n");
    const second = await nextProcess(input.repositoryRoot, first);
    const scan = await scanRepositoryKnowledge({ ...input, fileReadCache: second });
    expect(second.statistics).toEqual({ reused: 2, read: 1 });
    const abandoned = second.abandonedSnapshot();
    // legacy.txt was not reached, so it may still be current; README.md keeps only its new reading.
    expect(storedPaths(abandoned)).toEqual(["README.md", "legacy.txt", "notes.txt", "src/main.ts"]);
    const readme = abandoned!.entries.find(([key]) => key.startsWith("README.md\0"))!;
    expect((readme[1] as unknown[])[1]).toBe(
      scan.sources.find((source) => source.path === "README.md")!.contentHash,
    );
    expect(storedPaths(second.snapshot())).toEqual(["README.md", "notes.txt", "src/main.ts"]);
  });

  it("leaves out a reading it forgot when the scan stops before reading the file again", async () => {
    const input = await fixture();
    const first = new RepositoryFileReadCache(null, later);
    await scanRepositoryKnowledge({ ...input, fileReadCache: first });
    const second = await nextProcess(input.repositoryRoot, first);
    const controller = new AbortController();
    vi.mocked(readObservedSourceText).mockImplementationOnce(async () => {
      controller.abort();
      throw new Error("The stored hash names other bytes than the file holds.");
    });
    await expect(
      scanRepositoryKnowledge({ ...input, fileReadCache: second, signal: controller.signal }),
    ).rejects.toBeTruthy();
    const forgotten = vi.mocked(readObservedSourceText).mock.calls[0]![1].path;
    expect(storedPaths(second.abandonedSnapshot())).toEqual(
      ["README.md", "legacy.txt", "notes.txt", "src/main.ts"].filter((path) => path !== forgotten),
    );
  });
});
