import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { preparationCachePath, writePreparationCache } from "../src/preparation-cache-file.js";
import { PreparationCacheStore } from "../src/preparation-cache-shards.js";
import type { KeyedPreparationProjection } from "../src/types.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function root() {
  const path = await mkdtemp(resolve(tmpdir(), "lervo-preparation-shards-"));
  roots.push(path);
  return path;
}

/** Past the grace an unreferenced shard keeps, as a later query sees it. */
const later = () => Date.now() + 120_000;

function projection(count: number, header: unknown = { build: 1 }): KeyedPreparationProjection {
  return {
    header,
    entries: Array.from({ length: count }, (_, index) => [`key-${index}`, { value: index }]),
  };
}

function sorted(value: KeyedPreparationProjection | null) {
  return value === null
    ? null
    : {
        ...value,
        entries: [...value.entries].sort(([left], [right]) => left.localeCompare(right)),
      };
}

async function shardFiles(path: string): Promise<string[]> {
  const directory = resolve(
    path,
    preparationCachePath("source-units").replace(/\.cache$/u, ".shards"),
  );
  return (await readdir(directory)).filter((name) => name.endsWith(".cache")).sort();
}

/** Each shard file with its inode: a rewrite renames a new file over the name. */
async function shardInodes(path: string): Promise<string[]> {
  const directory = resolve(
    path,
    preparationCachePath("source-units").replace(/\.cache$/u, ".shards"),
  );
  return Promise.all(
    (await shardFiles(path)).map(
      async (name) => `${name}:${(await stat(resolve(directory, name))).ino}`,
    ),
  );
}

describe("a keyed preparation projection", () => {
  it("reads back what it stored", async () => {
    const path = await root();
    const stored = projection(300);
    expect(
      await new PreparationCacheStore(path, Date.now).write([["source-units", stored]]),
    ).toEqual([]);
    expect(sorted(await new PreparationCacheStore(path, Date.now).read("source-units"))).toEqual(
      sorted(stored),
    );
  });

  it("stores again only the shard whose keys moved, and nothing when no key moved", async () => {
    const path = await root();
    await new PreparationCacheStore(path, Date.now).write([["source-units", projection(300)]]);
    const before = await shardFiles(path);
    expect(before.length).toBeGreaterThan(32);
    const inodes = await shardInodes(path);

    const unchanged = new PreparationCacheStore(path, Date.now);
    await unchanged.read("source-units");
    await unchanged.write([["source-units", projection(300)]]);
    expect(await shardInodes(path)).toEqual(inodes);

    const moved = new PreparationCacheStore(path, Date.now);
    const loaded = (await moved.read("source-units"))!;
    await moved.write([
      ["source-units", { ...loaded, entries: [...loaded.entries, ["key-new", { value: -1 }]] }],
    ]);
    const after = await shardFiles(path);
    // One new shard; the one it replaces stays within the grace a concurrent writer may need.
    expect(after.filter((name) => !before.includes(name))).toHaveLength(1);
    expect(before.filter((name) => !after.includes(name))).toEqual([]);
    expect(sorted(await new PreparationCacheStore(path, Date.now).read("source-units"))).toEqual(
      sorted({ ...loaded, entries: [...loaded.entries, ["key-new", { value: -1 }]] }),
    );
  });

  it("stores every shard again when the header changes", async () => {
    const path = await root();
    await new PreparationCacheStore(path, Date.now).write([["source-units", projection(300)]]);
    const before = await shardFiles(path);
    const store = new PreparationCacheStore(path, Date.now);
    await store.read("source-units");
    // The same entries under another header must not be kept: the header binds their meaning.
    const entries = projection(300).entries.map(([key]) => [key, { value: key }] as const);
    await store.write([["source-units", { header: { build: 2 }, entries }]]);
    expect((await shardFiles(path)).filter((name) => !before.includes(name)).length).toBe(
      before.length,
    );
    expect(sorted(await new PreparationCacheStore(path, Date.now).read("source-units"))).toEqual(
      sorted({ header: { build: 2 }, entries }),
    );
  });

  it("loses only a corrupt shard's entries, and the next write stores them again", async () => {
    const path = await root();
    const stored = projection(300);
    await new PreparationCacheStore(path, Date.now).write([["source-units", stored]]);
    const [damaged] = await shardFiles(path);
    const directory = resolve(
      path,
      preparationCachePath("source-units").replace(/\.cache$/u, ".shards"),
    );
    await writeFile(resolve(directory, damaged!), "sha256:0\nnot a shard");
    const store = new PreparationCacheStore(path, Date.now);
    const read = (await store.read("source-units"))!;
    expect(read.entries.length).toBeGreaterThan(0);
    expect(read.entries.length).toBeLessThan(300);
    await store.write([["source-units", stored]]);
    expect(sorted(await new PreparationCacheStore(path, Date.now).read("source-units"))).toEqual(
      sorted(stored),
    );
  });

  it("removes a shard the manifest no longer names only after its grace", async () => {
    const path = await root();
    await new PreparationCacheStore(path, Date.now).write([["source-units", projection(300)]]);
    const before = await shardFiles(path);
    const shrunk = projection(1);
    const early = new PreparationCacheStore(path, Date.now);
    await early.read("source-units");
    await early.write([["source-units", shrunk]]);
    expect((await shardFiles(path)).length).toBeGreaterThanOrEqual(before.length);
    const late = new PreparationCacheStore(path, later);
    await late.read("source-units");
    await late.write([["source-units", shrunk]]);
    expect(await shardFiles(path)).toHaveLength(1);
    expect(sorted(await new PreparationCacheStore(path, Date.now).read("source-units"))).toEqual(
      sorted(shrunk),
    );
  });

  it("treats a manifest of another shape as a miss", async () => {
    const path = await root();
    for (const manifest of [
      { schemaVersion: 2, header: {}, shards: [] },
      { schemaVersion: 1, header: {}, shards: [] },
      { schemaVersion: 1, header: {}, shards: Array.from({ length: 64 }, () => ({ digest: "x" })) },
      { entries: [["key", 1]] },
    ]) {
      await writePreparationCache(path, "source-units", manifest);
      expect(await new PreparationCacheStore(path, Date.now).read("source-units")).toBeNull();
    }
  });
});
