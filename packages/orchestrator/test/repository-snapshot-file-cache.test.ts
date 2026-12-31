import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  capturePersistentRepositorySnapshot,
  captureRepositorySnapshot,
  rememberedRepositorySnapshotCacheCount,
  rememberRepositorySnapshotCaches,
} from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it("reuses persisted stat-identity hashes without changing snapshot semantics", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-snapshot-cache-"));
  roots.push(root);
  await writeFile(resolve(root, "a.txt"), "alpha\n");
  await writeFile(resolve(root, "b.txt"), "beta\n");
  const cache = resolve(root, ".lervo/state/cache/snapshot.json");
  // The first write would make this folder, which a capture names as left out.
  await mkdir(resolve(root, ".lervo/state"), { recursive: true });
  const first = await capturePersistentRepositorySnapshot(root, cache);
  expect(first).toEqual(await captureRepositorySnapshot(root));
  expect(JSON.parse(await readFile(cache, "utf8"))).toMatchObject({ schemaVersion: 1 });

  await writeFile(resolve(root, "b.txt"), "beta changed\n");
  const second = await capturePersistentRepositorySnapshot(root, cache);
  expect(second).toEqual(await captureRepositorySnapshot(root));
  expect(second.revision).not.toBe(first.revision);

  // A corrupt cache falls back to an ordinary full capture.
  await writeFile(cache, "{not json");
  expect(await capturePersistentRepositorySnapshot(root, cache)).toEqual(second);

  // So does one that parses but holds something other than a hash.
  const invalid = JSON.parse(await readFile(cache, "utf8")) as {
    entries: [string, { hash: string }][];
  };
  invalid.entries[0]![1].hash = "not a hash";
  await writeFile(`${cache}.invalid`, JSON.stringify(invalid));
  await rename(`${cache}.invalid`, cache);
  expect(await capturePersistentRepositorySnapshot(root, cache)).toEqual(second);
});

it("reads the cache again once another writer replaced the one this process wrote", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-snapshot-cache-writer-"));
  roots.push(root);
  await writeFile(resolve(root, "a.txt"), "alpha\n");
  const cache = resolve(root, ".lervo/state/cache/snapshot.json");
  const first = await capturePersistentRepositorySnapshot(root, cache);
  // Another process writes a cache whose entry trusts a wrong hash for the same stat identity.
  // Reading it shows in the result, which is how a trusted cache behaves; keeping the remembered
  // one would hide that the file changed.
  const written = JSON.parse(await readFile(cache, "utf8")) as {
    entries: [string, { hash: string }][];
  };
  const forged = `sha256:${"f".repeat(64)}`;
  written.entries[0]![1].hash = forged;
  await writeFile(`${cache}.other`, JSON.stringify(written));
  await rename(`${cache}.other`, cache);
  const second = await capturePersistentRepositorySnapshot(root, cache);
  expect(second.files["a.txt"]).toBe(forged);
  expect(first.files["a.txt"]).not.toBe(forged);
});

it("keeps no written cache in memory in a process that only writes them (pli_b2a16e3b)", async () => {
  const folders = await Promise.all(
    [0, 1, 2].map(() => mkdtemp(resolve(tmpdir(), "lervo-snapshot-cache-memory-"))),
  );
  roots.push(...folders);
  const capture = async (root: string) => {
    await writeFile(resolve(root, "a.txt"), "alpha\n");
    return capturePersistentRepositorySnapshot(root, resolve(root, ".lervo/state/cache/s.json"));
  };
  try {
    // A long-lived reader keeps what it wrote, up to its limit, oldest first out.
    rememberRepositorySnapshotCaches(2);
    for (const root of folders) await capture(root);
    expect(rememberedRepositorySnapshotCacheCount()).toBe(2);
    // The ADE core keeps none, and lowering the limit lets go of what it held.
    rememberRepositorySnapshotCaches(0);
    expect(rememberedRepositorySnapshotCacheCount()).toBe(0);
    const snapshot = await capture(folders[0]!);
    expect(rememberedRepositorySnapshotCacheCount()).toBe(0);
    // The cache on disk is still written for the sessions that read it.
    expect(snapshot).toEqual(await captureRepositorySnapshot(folders[0]!));
    expect(
      JSON.parse(await readFile(resolve(folders[0]!, ".lervo/state/cache/s.json"), "utf8")),
    ).toMatchObject({ schemaVersion: 1 });
  } finally {
    rememberRepositorySnapshotCaches(8);
  }
});

it("writes the cache only when a file or an ignored path changed", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-snapshot-cache-unchanged-"));
  roots.push(root);
  await writeFile(resolve(root, "a.txt"), "alpha\n");
  await writeFile(resolve(root, "b.txt"), "beta\n");
  const cache = resolve(root, ".lervo/state/cache/snapshot.json");
  await mkdir(resolve(root, ".lervo/state"), { recursive: true });
  // A write replaces the file, so its inode and times tell whether one happened.
  const stored = async () => {
    const { ino, mtimeNs } = await lstat(cache, { bigint: true });
    return `${ino}:${mtimeNs}`;
  };
  const capture = () => capturePersistentRepositorySnapshot(root, cache);
  try {
    // With no cache in memory, as in a hook process, and then with one, as in a resident.
    for (const limit of [0, 8]) {
      rememberRepositorySnapshotCaches(limit);
      const first = await capture();
      const before = await stored();
      expect(await capture()).toEqual(first);
      expect(await capture()).toEqual(first);
      expect(await stored()).toBe(before);
      expect(rememberedRepositorySnapshotCacheCount()).toBe(limit === 0 ? 0 : 1);

      // Each kind of change is stored: new bytes, a new file, a removed file.
      let last = before;
      for (const change of [
        () => writeFile(resolve(root, "b.txt"), `beta ${limit}\n`),
        () => writeFile(resolve(root, "c.txt"), "gamma\n"),
        () => rm(resolve(root, "c.txt")),
      ]) {
        await change();
        expect(await capture()).toEqual(await captureRepositorySnapshot(root));
        const now = await stored();
        expect(now).not.toBe(last);
        last = now;
      }
    }
  } finally {
    rememberRepositorySnapshotCaches(8);
  }
});
