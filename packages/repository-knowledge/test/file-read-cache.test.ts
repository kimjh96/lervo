import { mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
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
import {
  preparationCachePath,
  readPreparationCache,
  writePreparationCache,
} from "../src/preparation-cache-file.js";
import { defaultRepositoryKnowledgePolicy } from "../src/policy.js";
import { readRepositoryFile } from "../src/scanner-file-source.js";
import { scanRepositoryKnowledge } from "../src/scanner.js";

vi.mock("../src/scanner-file-source.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/scanner-file-source.js")>();
  return { ...original, readRepositoryFile: vi.fn(original.readRepositoryFile) };
});

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.mocked(readRepositoryFile).mockClear();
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
  const snapshot = cache.snapshot();
  if (snapshot !== null) await writePreparationCache(root, "file-reads", snapshot);
  cache.release();
  return new RepositoryFileReadCache(await readPreparationCache(root, "file-reads"), now);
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
    expect(await scanRepositoryKnowledge({ ...input, fileReadCache: second })).toEqual(full);
    expect(vi.mocked(readRepositoryFile)).not.toHaveBeenCalled();
    expect(second.statistics).toEqual({ reused: 4, read: 0 });
    expect(second.snapshot()).toBeNull();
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
    expect(await scanRepositoryKnowledge({ ...input, fileReadCache: second })).toEqual(
      await scanRepositoryKnowledge(input),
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
    expect(await scanRepositoryKnowledge({ ...input, fileReadCache: second })).toEqual(
      await scanRepositoryKnowledge(input),
    );
    expect(second.statistics).toEqual({ reused: 3, read: 1 });
    expect(
      second
        .snapshot()
        ?.entries.map((entry) => entry[0])
        .sort(),
    ).toEqual(["README.md", "notes.txt", "src/extra.ts", "src/main.ts"]);
  });

  it("reads every file again when the stored cache is malformed or from another schema", async () => {
    const input = await fixture();
    const full = await scanRepositoryKnowledge(input);
    const first = new RepositoryFileReadCache(null, later);
    await scanRepositoryKnowledge({ ...input, fileReadCache: first });
    const snapshot = first.snapshot()!;
    const malformed = [
      { ...snapshot, schemaVersion: 2 },
      { ...snapshot, entries: "not entries" },
      { ...snapshot, entries: [...snapshot.entries, snapshot.entries[0]] },
      {
        ...snapshot,
        entries: snapshot.entries.map((entry) => [
          ...entry.slice(0, 3),
          "sha256:short",
          ...entry.slice(4),
        ]),
      },
      "garbage",
    ];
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
    const damaged = {
      ...snapshot,
      entries: snapshot.entries.map((entry) =>
        entry[0] === "src/main.ts" ? [entry[0], entry[1], entry[2] + 1, ...entry.slice(3)] : entry,
      ),
    };
    const cache = new RepositoryFileReadCache(damaged, later);
    expect(await scanRepositoryKnowledge({ ...input, fileReadCache: cache })).toEqual(full);
    expect(cache.statistics).toEqual({ reused: 3, read: 1 });
  });

  it("rewrites the cache when a file only leaves, so a renamed secret's bytes leave with it", async () => {
    const input = await fixture();
    await writeFile(resolve(input.repositoryRoot, "settings.txt"), "TOKEN=cobalt-visible-secret\n");
    const first = new RepositoryFileReadCache(null, later);
    await scanRepositoryKnowledge({ ...input, fileReadCache: first });
    expect(first.snapshot()?.entries.map((entry) => entry[0])).toContain("settings.txt");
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
    const stored = await readFile(
      resolve(input.repositoryRoot, preparationCachePath("file-reads")),
    );
    expect(stored.includes("cobalt-visible-secret")).toBe(false);
  });

  it("keeps only the last attempt's files when the same cache scans again", async () => {
    const input = await fixture();
    const cache = new RepositoryFileReadCache(null, later);
    await scanRepositoryKnowledge({ ...input, fileReadCache: cache });
    await rm(resolve(input.repositoryRoot, "legacy.txt"));
    await scanRepositoryKnowledge({ ...input, fileReadCache: cache });
    expect(
      cache
        .snapshot()
        ?.entries.map((entry) => entry[0])
        .sort(),
    ).toEqual(["README.md", "notes.txt", "src/main.ts"]);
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
    await RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root });
    expect(vi.mocked(readRepositoryFile).mock.calls.map((call) => call[1].path)).toEqual([]);
  });
});
