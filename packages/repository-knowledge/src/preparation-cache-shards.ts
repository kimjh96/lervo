import { serialize } from "node:v8";

import {
  MAXIMUM_PREPARATION_CACHE_BYTES,
  PREPARATION_FILE_HEADER_BYTES,
  preparationPayload,
  readPreparationCache,
  readPreparationShard,
  sweepRetiredPreparationCaches,
  sweepUnreferencedShards,
  touchPreparationShards,
  writeFailureReason,
  writePreparationManifest,
  writePreparationShards,
  type PreparationPayload,
} from "./preparation-cache-file.js";
import { recordedCaches, type PreparationCacheTry } from "./stopped-preparation.js";
import type {
  KeyedPreparationProjection,
  PreparationCacheName,
  UnwrittenPreparationCache,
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

interface HeldShard {
  stored: StoredShard;
  keys: ReadonlySet<string>;
}

/** What one read found, so the write after it can keep every shard whose keys did not move. */
interface LoadedProjection {
  /** Its serialized header; null when no shard is held, since only a shard is kept under it. */
  header: Buffer | null;
  shards: (HeldShard | null)[];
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

/** Whether a held shard's keys are exactly these entries' keys, each of which occurs once. */
function sameKeys(held: HeldShard, entries: readonly [string, unknown][]): boolean {
  return held.keys.size === entries.length && entries.every(([key]) => held.keys.has(key));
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
function shardEntries(
  value: unknown,
  shard: number,
): { entries: [string, unknown][]; keys: ReadonlySet<string> } | null {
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
  return { entries: value as [string, unknown][], keys: seen };
}

/**
 * Stores keyed query-preparation projections as a manifest and content-addressed shards (ADR-0831).
 * A projection's entries are keyed so that a key determines its value under the header; a write
 * therefore stores again only shards whose key set moved, and a read that finds a shard missing or
 * corrupt loses only that shard's entries, which the next write stores again.
 */
export class PreparationCacheStore {
  private readonly loaded = new Map<PreparationCacheName, LoadedProjection>();
  private readonly outcomes = new Map<PreparationCacheName, PreparationCacheTry>();

  constructor(
    private readonly root: string,
    readonly now: () => number,
  ) {}

  async read(name: PreparationCacheName): Promise<KeyedPreparationProjection | null> {
    this.loaded.delete(name);
    const manifest = await readPreparationCache(this.root, name);
    if (!validManifest(manifest)) return null;
    const entries: [string, unknown][] = [];
    const shards: LoadedProjection["shards"] = [];
    for (const [index, stored] of manifest.shards.entries()) {
      const held =
        stored === null
          ? null
          : shardEntries(await readPreparationShard(this.root, name, stored.digest), index);
      shards.push(stored === null || held === null ? null : { stored, keys: held.keys });
      if (held !== null) entries.push(...held.entries);
    }
    const header = shards.some((shard) => shard !== null) ? serialize(manifest.header) : null;
    this.loaded.set(name, { header, shards });
    return { header: manifest.header, entries };
  }

  /**
   * Stores each computed projection in order. One that is undefined was not computed and is
   * skipped. One that is null adds nothing to what is stored, so what is stored is written again,
   * and only where a record says that an earlier write failed (ADR-0838, item 4). Returns why a
   * projection was not stored; the bound covers its manifest and every shard the manifest names.
   */
  async write(
    projections: readonly (readonly [
      PreparationCacheName,
      KeyedPreparationProjection | null | undefined,
    ])[],
  ): Promise<UnwrittenPreparationCache[]> {
    const unstored: UnwrittenPreparationCache[] = [];
    const recorded = projections.some(([, projection]) => projection === null)
      ? await recordedCaches(this.root)
      : new Set<PreparationCacheName>();
    for (const [name, computed] of projections) {
      const projection =
        computed === null && recorded.has(name) ? await this.readToStoreAgain(name) : computed;
      if (projection === undefined || projection === null) continue;
      const result = await this.writeOne(name, projection).catch(
        (error: unknown): UnwrittenPreparationCache => ({
          cache: name,
          code: "preparation_cache_write_failed",
          reason: writeFailureReason(error),
        }),
      );
      this.outcomes.set(name, { at: this.now(), unstored: result });
      if (result !== null) unstored.push(result);
    }
    await sweepRetiredPreparationCaches(this.root);
    return unstored;
  }

  /** The last write of each cache this store tried to write. */
  tried(): ReadonlyMap<PreparationCacheName, PreparationCacheTry> {
    return this.outcomes;
  }

  /**
   * What is stored of a cache, for a write that keeps no shard, so that it tries each folder the
   * stored entries need. A cache without entries needs no shard: its write tries the manifest alone,
   * and says nothing of a shard folder that refuses. Null where nothing is stored to write.
   */
  private async readToStoreAgain(
    name: PreparationCacheName,
  ): Promise<KeyedPreparationProjection | null> {
    const stored = await this.read(name);
    this.loaded.delete(name);
    return stored;
  }

  private async writeOne(
    name: PreparationCacheName,
    projection: KeyedPreparationProjection,
  ): Promise<UnwrittenPreparationCache | null> {
    const grouped = Array.from(
      { length: PREPARATION_CACHE_SHARDS },
      () => [] as [string, unknown][],
    );
    for (const entry of projection.entries) grouped[shardOf(entry[0])]!.push([entry[0], entry[1]]);
    const loaded = this.loaded.get(name);
    const header = projection.entries.length === 0 ? null : serialize(projection.header);
    const sameHeader = header !== null && loaded?.header?.equals(header) === true;
    const now = this.now();
    const written: LoadedProjection = { header, shards: [] };
    const pending: PreparationPayload[] = [];
    let bytes = 0;
    const unmoved = grouped.map((entries, index) => {
      const held = sameHeader && entries.length > 0 ? loaded.shards[index] : null;
      return held != null && sameKeys(held, entries) ? held : null;
    });
    // A kept shard is marked in use before the manifest names it, so a concurrent writer's sweep
    // leaves it; one that writer already removed is stored again like a moved shard.
    const marked = await touchPreparationShards(
      this.root,
      name,
      unmoved.flatMap((held) => (held === null ? [] : [held.stored.digest])),
      now,
    );
    for (const [index, entries] of grouped.entries()) {
      if (entries.length === 0) {
        written.shards.push(null);
        continue;
      }
      const kept = unmoved[index] ?? null;
      if (kept !== null && marked.has(kept.stored.digest)) {
        written.shards.push(kept);
        bytes += kept.stored.bytes;
        continue;
      }
      const payload = preparationPayload(entries);
      const stored = {
        digest: payload.digest,
        bytes: payload.bytes.byteLength + PREPARATION_FILE_HEADER_BYTES,
      };
      written.shards.push({ stored, keys: new Set(entries.map(([key]) => key)) });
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
    // The manifest replaces the old one only once every shard it names is stored.
    const failed =
      (pending.length === 0 ? null : await writePreparationShards(this.root, name, pending)) ??
      (await writePreparationManifest(this.root, name, manifest));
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
