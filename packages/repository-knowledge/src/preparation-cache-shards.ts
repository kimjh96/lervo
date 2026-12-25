import { serialize } from "node:v8";

import { sha256 } from "./integrity.js";
import {
  MAXIMUM_PREPARATION_CACHE_BYTES,
  PREPARATION_FILE_HEADER_BYTES,
  preparationPayload,
  readPreparationCache,
  readPreparationShard,
  sweepRetiredPreparationCaches,
  sweepUnreferencedShards,
  touchPreparationShard,
  writeFailureReason,
  writePreparationManifest,
  writePreparationShard,
  type PreparationPayload,
} from "./preparation-cache-file.js";
import type {
  KeyedPreparationProjection,
  PreparationCacheName,
  UnstoredPreparationCache,
} from "./types.js";

/** Shards per projection. A write stores again only the shards whose keys moved (ADR-0831). */
const PREPARATION_CACHE_SHARDS = 64;
/**
 * How long a shard the manifest does not name is kept: long enough that a concurrent writer that
 * has stored or kept its shards but not yet replaced the manifest keeps them.
 */
const UNREFERENCED_SHARD_GRACE_MS = 60_000;
const MANIFEST_SCHEMA_VERSION = 1;

interface StoredShard {
  digest: string;
  /** The stored file's size, checksum line included, so an unchanged shard counts toward the bound. */
  bytes: number;
}

interface ShardManifest {
  schemaVersion: typeof MANIFEST_SCHEMA_VERSION;
  header: unknown;
  shards: (StoredShard | null)[];
}

/** What one read found, so the write after it can keep every shard whose keys did not move. */
interface LoadedProjection {
  header: Buffer;
  shards: ({ stored: StoredShard; keys: string } | null)[];
}

/** FNV-1a over UTF-16 code units: a stable, cheap spread of keys over the shards. */
function shardOf(key: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < key.length; index++) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % PREPARATION_CACHE_SHARDS;
}

function keyDigest(keys: string[]): string {
  return sha256(keys.sort().join("\0"));
}

function validManifest(value: unknown): value is ShardManifest {
  const manifest = value as Partial<ShardManifest> | null;
  return (
    manifest?.schemaVersion === MANIFEST_SCHEMA_VERSION &&
    Array.isArray(manifest.shards) &&
    manifest.shards.length === PREPARATION_CACHE_SHARDS &&
    manifest.shards.every(
      (shard) =>
        shard === null ||
        (typeof shard?.digest === "string" &&
          /^sha256:[a-f0-9]{64}$/u.test(shard.digest) &&
          Number.isSafeInteger(shard.bytes) &&
          shard.bytes > 0),
    )
  );
}

/** A shard's entries, or null when any entry is not a keyed pair of this shard or repeats a key. */
function shardEntries(value: unknown, shard: number): [string, unknown][] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  for (const entry of value as unknown[]) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      typeof entry[0] !== "string" ||
      shardOf(entry[0]) !== shard ||
      seen.has(entry[0])
    )
      return null;
    seen.add(entry[0]);
  }
  return value as [string, unknown][];
}

/**
 * Stores keyed query-preparation projections as a manifest and content-addressed shards (ADR-0831).
 * A projection's entries are keyed so that a key determines its value under the header; a write
 * therefore stores again only shards whose key set moved, and a read that finds a shard missing or
 * corrupt loses only that shard's entries, which the next write stores again.
 */
export class PreparationCacheStore {
  private readonly loaded = new Map<PreparationCacheName, LoadedProjection>();

  constructor(
    private readonly root: string,
    private readonly now: () => number,
  ) {}

  async read(name: PreparationCacheName): Promise<KeyedPreparationProjection | null> {
    this.loaded.delete(name);
    const manifest = await readPreparationCache(this.root, name);
    if (!validManifest(manifest)) return null;
    let header: Buffer;
    try {
      header = serialize(manifest.header);
    } catch {
      return null;
    }
    const entries: [string, unknown][] = [];
    const shards: LoadedProjection["shards"] = [];
    for (const [index, stored] of manifest.shards.entries()) {
      const values =
        stored === null
          ? null
          : shardEntries(await readPreparationShard(this.root, name, stored.digest), index);
      shards.push(
        stored === null || values === null
          ? null
          : { stored, keys: keyDigest(values.map(([key]) => key)) },
      );
      if (values !== null) entries.push(...values);
    }
    this.loaded.set(name, { header, shards });
    return { header: manifest.header, entries };
  }

  /**
   * Stores each computed projection in order; one that was not computed is skipped. Returns why a
   * projection was not stored; the bound covers its manifest and every shard the manifest names.
   */
  async write(
    projections: readonly (readonly [
      PreparationCacheName,
      KeyedPreparationProjection | null | undefined,
    ])[],
  ): Promise<UnstoredPreparationCache[]> {
    const unstored: UnstoredPreparationCache[] = [];
    for (const [name, projection] of projections) {
      if (projection === undefined || projection === null) continue;
      const result = await this.writeOne(name, projection).catch(
        (error: unknown): UnstoredPreparationCache => ({
          cache: name,
          code: "preparation_cache_write_failed",
          reason: writeFailureReason(error),
        }),
      );
      if (result !== null) unstored.push(result);
    }
    await sweepRetiredPreparationCaches(this.root);
    return unstored;
  }

  private async writeOne(
    name: PreparationCacheName,
    projection: KeyedPreparationProjection,
  ): Promise<UnstoredPreparationCache | null> {
    const grouped = Array.from(
      { length: PREPARATION_CACHE_SHARDS },
      () => [] as [string, unknown][],
    );
    for (const entry of projection.entries) grouped[shardOf(entry[0])]!.push([entry[0], entry[1]]);
    const loaded = this.loaded.get(name);
    const header = serialize(projection.header);
    const sameHeader = loaded !== undefined && header.equals(loaded.header);
    const now = this.now();
    const written: LoadedProjection = { header, shards: [] };
    const pending: PreparationPayload[] = [];
    let bytes = 0;
    for (const [index, entries] of grouped.entries()) {
      if (entries.length === 0) {
        written.shards.push(null);
        continue;
      }
      const keys = keyDigest(entries.map(([key]) => key));
      const kept = sameHeader ? loaded.shards[index] : null;
      // A kept shard is marked in use before the manifest names it, so a concurrent writer's sweep
      // leaves it; one that writer already removed is stored again like a moved shard.
      if (
        kept != null &&
        kept.keys === keys &&
        (await touchPreparationShard(this.root, name, kept.stored.digest, now))
      ) {
        written.shards.push(kept);
        bytes += kept.stored.bytes;
        continue;
      }
      const payload = preparationPayload(entries);
      const stored = {
        digest: payload.digest,
        bytes: payload.bytes.byteLength + PREPARATION_FILE_HEADER_BYTES,
      };
      written.shards.push({ stored, keys });
      pending.push(payload);
      bytes += stored.bytes;
    }
    const shards = written.shards.map((shard) => shard?.stored ?? null);
    const manifest = preparationPayload({
      schemaVersion: MANIFEST_SCHEMA_VERSION,
      header: projection.header,
      shards,
    } satisfies ShardManifest);
    bytes += manifest.bytes.byteLength + PREPARATION_FILE_HEADER_BYTES;
    if (bytes > MAXIMUM_PREPARATION_CACHE_BYTES)
      return {
        cache: name,
        code: "preparation_cache_oversize",
        bytes,
        maximumBytes: MAXIMUM_PREPARATION_CACHE_BYTES,
      };
    for (const payload of pending) {
      const failed = await writePreparationShard(this.root, name, payload);
      if (failed !== null) return failed;
    }
    // The manifest replaces the old one only once every shard it names is stored.
    const failed = await writePreparationManifest(this.root, name, manifest);
    if (failed !== null) return failed;
    // A later write from this store keeps what this one stored, as it keeps what a read found.
    this.loaded.set(name, written);
    await sweepUnreferencedShards(
      this.root,
      name,
      shards.flatMap((shard) => (shard === null ? [] : [shard.digest])),
      now,
      UNREFERENCED_SHARD_GRACE_MS,
    );
    return null;
  }
}
