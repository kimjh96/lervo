import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MAXIMUM_PREPARATION_CACHE_BYTES,
  preparationCachePath,
  readPreparationCache,
  readPreparationShard,
  writePreparationCache,
} from "../src/preparation-cache-file.js";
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

function shardDirectory(path: string): string {
  return resolve(path, preparationCachePath("source-units").replace(/\.cache$/u, ".shards"));
}

/** Ages every stored shard past the grace, as a repository queried an hour ago leaves them. */
async function ageShards(path: string): Promise<void> {
  const old = new Date(Date.now() - 3_600_000);
  for (const name of await shardFiles(path))
    await utimes(resolve(shardDirectory(path), name), old, old);
}

async function shardFiles(path: string): Promise<string[]> {
  const directory = shardDirectory(path);
  return (await readdir(directory)).filter((name) => name.endsWith(".cache")).sort();
}

/** The digests the manifest names, in shard order. */
async function shardDigests(path: string): Promise<string[]> {
  const manifest = (await readPreparationCache(path, "source-units")) as {
    shards: ({ digest: string } | null)[];
  };
  return manifest.shards.flatMap((shard) => (shard === null ? [] : [shard.digest]));
}

/** Each shard file with its inode: a rewrite renames a new file over the name. */
async function shardInodes(path: string): Promise<string[]> {
  const directory = shardDirectory(path);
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

  it("stores a projection without forcing any of its files to the disk", async () => {
    const path = await root();
    const probe = await open(path, "r");
    const sync = vi.spyOn(Object.getPrototypeOf(probe) as typeof probe, "sync");
    const datasync = vi.spyOn(Object.getPrototypeOf(probe) as typeof probe, "datasync");
    await probe.close();
    try {
      await new PreparationCacheStore(path, Date.now).write([["source-units", projection(300)]]);
      expect((await shardFiles(path)).length).toBeGreaterThan(32);
      expect(sync.mock.calls.length + datasync.mock.calls.length).toBe(0);
    } finally {
      sync.mockRestore();
      datasync.mockRestore();
    }
  });

  it("keeps the old manifest when a shard could not be stored", async () => {
    const path = await root();
    const store = new PreparationCacheStore(path, Date.now);
    await store.write([["source-units", projection(300)]]);
    await chmod(shardDirectory(path), 0o500);
    try {
      expect(await store.write([["source-units", projection(301)]])).toEqual([
        { cache: "source-units", code: "preparation_cache_write_failed", reason: "EACCES" },
      ]);
    } finally {
      await chmod(shardDirectory(path), 0o700);
    }
    expect(sorted(await new PreparationCacheStore(path, Date.now).read("source-units"))).toEqual(
      sorted(projection(300)),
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

    // Null says that what is stored is all there is; without a record of a failure it is no write.
    await unchanged.write([["source-units", null]]);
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

  it("stores again a shard where a new key took another's place", async () => {
    const path = await root();
    const others = projection(300).entries.map(([key, value]) => [`other-${key}`, value] as const);
    const both = { header: { build: 1 }, entries: [...projection(300).entries, ...others] };
    await new PreparationCacheStore(path, Date.now).write([["source-units", both]]);
    // Two keys of one shard: the stored shard holds one, and the next write holds the other.
    const [digest] = await shardDigests(path);
    const together = (await readPreparationShard(path, "source-units", digest!)) as [string, 0][];
    const [first, second] = together.map(([key]) => key);
    const holding = (key: string) => ({
      header: { build: 1 },
      entries: both.entries.filter((entry) => entry[0] === key),
    });
    await new PreparationCacheStore(path, Date.now).write([["source-units", holding(first!)]]);
    const store = new PreparationCacheStore(path, Date.now);
    await store.read("source-units");
    await store.write([["source-units", holding(second!)]]);
    expect(await new PreparationCacheStore(path, Date.now).read("source-units")).toEqual(
      holding(second!),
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
    const directory = shardDirectory(path);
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

  it("marks every shard it keeps as in use, so a concurrent writer's sweep leaves it", async () => {
    const path = await root();
    await new PreparationCacheStore(path, Date.now).write([["source-units", projection(300)]]);
    await ageShards(path);
    const at = Date.now();
    const store = new PreparationCacheStore(path, () => at);
    await store.read("source-units");
    expect(await store.write([["source-units", projection(300)]])).toEqual([]);
    const times = await Promise.all(
      (await shardFiles(path)).map(
        async (name) => (await stat(resolve(shardDirectory(path), name))).mtimeMs,
      ),
    );
    expect(times.length).toBeGreaterThan(32);
    for (const time of times) expect(Math.abs(time - at)).toBeLessThan(1_000);
  });

  it("stores again a kept shard that an overlapping writer's sweep removed", async () => {
    const path = await root();
    await new PreparationCacheStore(path, Date.now).write([["source-units", projection(300)]]);
    await ageShards(path);
    const slower = new PreparationCacheStore(path, Date.now);
    const faster = new PreparationCacheStore(path, Date.now);
    await slower.read("source-units");
    await faster.read("source-units");
    // Each process saw a different file added. The faster one stores the shard its key moved and
    // sweeps that shard's aged file; the slower one keeps that file, which its manifest must not
    // name while it is gone.
    const base = projection(300).entries;
    const fasterView = { header: { build: 1 }, entries: [...base, ["key-faster", 1] as const] };
    const slowerView = { header: { build: 1 }, entries: [...base, ["key-slower", 1] as const] };
    const before = await shardFiles(path);
    expect(await faster.write([["source-units", fasterView]])).toEqual([]);
    const stored = new Set(await shardFiles(path));
    const after = (name: string) => stored.has(name);
    const swept = before.filter((name) => !after(name));
    expect(swept).toHaveLength(1);
    expect(await slower.write([["source-units", slowerView]])).toEqual([]);
    expect(await shardFiles(path)).toEqual(expect.arrayContaining(swept));
    expect(sorted(await new PreparationCacheStore(path, Date.now).read("source-units"))).toEqual(
      sorted(slowerView),
    );
  });

  it("counts every shard it keeps toward the bound", async () => {
    const path = await root();
    await new PreparationCacheStore(path, Date.now).write([["source-units", projection(300)]]);
    expect(await shardFiles(path)).toHaveLength(64);
    // Shards stored as large as a large repository's fill the bound together but not one by one.
    const manifest = (await readPreparationCache(path, "source-units")) as {
      shards: { digest: string; bytes: number }[];
    };
    const large = Math.ceil(MAXIMUM_PREPARATION_CACHE_BYTES / 63);
    await writePreparationCache(path, "source-units", {
      ...manifest,
      shards: manifest.shards.map((shard) => ({ ...shard, bytes: large })),
    });
    const store = new PreparationCacheStore(path, Date.now);
    const loaded = (await store.read("source-units"))!;
    const moved = { ...loaded, entries: [...loaded.entries, ["key-new", { value: -1 }] as const] };
    const [unstored] = await store.write([["source-units", moved]]);
    expect(unstored).toMatchObject({
      cache: "source-units",
      code: "preparation_cache_oversize",
      maximumBytes: MAXIMUM_PREPARATION_CACHE_BYTES,
    });
    expect((unstored as { bytes: number }).bytes).toBeGreaterThan(63 * large);
  });

  it("removes what earlier builds kept of a retired projection on its next write", async () => {
    const path = await root();
    const directory = resolve(path, preparationCachePath("source-units"), "..");
    await new PreparationCacheStore(path, Date.now).write([["source-units", projection(1)]]);
    await writeFile(resolve(directory, "concept-sidecars.cache"), "old");
    await mkdir(resolve(directory, "concept-sidecars.shards"));
    await writeFile(
      resolve(directory, "concept-sidecars.shards", `${"a".repeat(64)}.cache`),
      "old",
    );
    await new PreparationCacheStore(path, Date.now).write([["source-units", projection(2)]]);
    expect(
      (await readdir(directory)).filter((name) => name.startsWith("concept-sidecars")),
    ).toEqual([]);
  });

  it("removes a link left at a retired projection's shards, not what it points to", async () => {
    const path = await root();
    const directory = resolve(path, preparationCachePath("source-units"), "..");
    const outside = resolve(path, "outside");
    await mkdir(outside);
    await writeFile(resolve(outside, "kept.txt"), "kept");
    await new PreparationCacheStore(path, Date.now).write([["source-units", projection(1)]]);
    await symlink(outside, resolve(directory, "concept-sidecars.shards"));
    await new PreparationCacheStore(path, Date.now).write([["source-units", projection(2)]]);
    expect(await readdir(directory)).not.toContain("concept-sidecars.shards");
    expect(await readdir(outside)).toEqual(["kept.txt"]);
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
