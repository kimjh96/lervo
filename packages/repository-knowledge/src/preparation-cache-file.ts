import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, lutimes, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { deserialize, serialize } from "node:v8";

import { forFilesTogether } from "./files-together.js";
import { sha256 } from "./integrity.js";
import { readSafePublication } from "./repository-publication-files.js";
import type { PreparationCacheName, UnwrittenPreparationCache } from "./types.js";

const directoryParts = [".lervo", "state", "knowledge", "indexes", "query-preparation"];
/** Where every cache is, as a path in the repository. */
export const PREPARATION_CACHE_DIRECTORY = directoryParts.join("/");
/** The storage backstop for one projection: its manifest and all of its shards together. */
export const MAXIMUM_PREPARATION_CACHE_BYTES = 128 * 1024 * 1024;
type CacheName = PreparationCacheName;
const RUNTIME = `${process.versions.node}/${process.versions.unicode}/${process.versions.icu}`;
/** The checksum line before every payload: `sha256:` and 64 hexadecimal digits, then a newline. */
export const PREPARATION_FILE_HEADER_BYTES = 72;

export function preparationCachePath(name: CacheName): string {
  return `${PREPARATION_CACHE_DIRECTORY}/${name}.cache`;
}

function shardDirectoryParts(name: CacheName): string[] {
  return [...directoryParts, `${name}.shards`];
}

function shardFileName(digest: string): string {
  return `${digest.slice("sha256:".length)}.cache`;
}

/** One payload as it is stored: its checksum, which is also a shard's name, and its bytes. */
export interface PreparationPayload {
  digest: string;
  bytes: Buffer;
}

/** Serializes a value in the runtime-bound envelope every preparation file uses. */
export function preparationPayload(value: unknown): PreparationPayload {
  const bytes = serialize({ schemaVersion: 2, runtime: RUNTIME, value });
  return { digest: sha256(bytes), bytes };
}

/** A corrupt or unavailable file is a miss: null, never a failed or incomplete source scan. */
async function readPreparationFile(
  root: string,
  path: string,
): Promise<{ digest: string; value: unknown } | null> {
  const bytes = await readSafePublication(root, path, MAXIMUM_PREPARATION_CACHE_BYTES);
  if (bytes === null) return null;
  try {
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const split = buffer.indexOf(10);
    if (split !== PREPARATION_FILE_HEADER_BYTES - 1) return null;
    const payload = buffer.subarray(split + 1);
    const digest = buffer.subarray(0, split).toString("ascii");
    if (digest !== sha256(payload)) return null;
    const envelope = deserialize(payload) as {
      schemaVersion?: unknown;
      runtime?: unknown;
      value?: unknown;
    } | null;
    return envelope?.schemaVersion === 2 && envelope.runtime === RUNTIME
      ? { digest, value: envelope.value }
      : null;
  } catch {
    return null;
  }
}

/** A projection's single file, which for a keyed projection is its manifest. */
export async function readPreparationCache(root: string, name: CacheName): Promise<unknown> {
  return (await readPreparationFile(root, preparationCachePath(name)))?.value ?? null;
}

/** One shard of a keyed projection; null unless its bytes still carry the digest that names it. */
export async function readPreparationShard(
  root: string,
  name: CacheName,
  digest: string,
): Promise<unknown> {
  const path = [...shardDirectoryParts(name), shardFileName(digest)].join("/");
  const read = await readPreparationFile(root, path);
  return read?.digest === digest ? read.value : null;
}

/**
 * A folder under the repository, created where it is missing. Null when a part of its path is a link
 * or not a folder; any other failure is thrown.
 */
export async function cacheDirectory(
  root: string,
  parts: readonly string[],
): Promise<string | null> {
  let path = resolve(root);
  const rootStats = await lstat(path);
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) return null;
  for (const part of parts) {
    path = resolve(path, part);
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const stats = await lstat(path);
    if (!stats.isDirectory() || stats.isSymbolicLink()) return null;
  }
  return path;
}

/**
 * Stores payloads in one directory, each by atomic replacement. A temporary file is owned by its
 * writing process and swept by a later write only once that process has ended. The directory is
 * checked and swept once for all of them, and several are written at once. Returns null once every
 * payload is stored, or why the first one that failed was not; no other is started after it.
 *
 * No file is forced to the disk. A file that a power loss cuts short fails its checksum and reads
 * as a miss, and the next preparation stores it again, so the wait would protect nothing (ADR-0831).
 */
async function writePreparationFiles(
  root: string,
  name: CacheName,
  parts: readonly string[],
  files: readonly { fileName: string; payload: PreparationPayload }[],
): Promise<UnwrittenPreparationCache | null> {
  try {
    const directory = await cacheDirectory(root, parts);
    if (directory === null) return { cache: name, code: "preparation_cache_directory_unsafe" };
    await sweepAbandonedTemporaries(directory, name);
    await forFilesTogether(files, ({ fileName, payload }) =>
      replaceCacheFile(directory, name, fileName, [`${payload.digest}\n`, payload.bytes]),
    );
    return null;
  } catch (error) {
    // Persistence is optional: the fresh computation and its failure meanings stay intact.
    return {
      cache: name,
      code: "preparation_cache_write_failed",
      reason: writeFailureReason(error),
    };
  }
}

/** Writes one file of a cache's writer whole or not at all: a temporary file takes its place. */
export async function replaceCacheFile(
  directory: string,
  name: CacheName,
  fileName: string,
  content: readonly (string | Buffer)[],
): Promise<void> {
  const temporary = resolve(directory, `.${name}-${process.pid}-${randomUUID()}.tmp`);
  try {
    const handle = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      for (const part of content) await handle.writeFile(part);
    } finally {
      await handle.close();
    }
    await rename(temporary, resolve(directory, fileName));
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

/** Replaces a projection's single file. The bound itself never moves. */
export async function writePreparationCache(
  root: string,
  name: CacheName,
  value: unknown,
): Promise<UnwrittenPreparationCache | null> {
  let payload: PreparationPayload;
  try {
    payload = preparationPayload(value);
  } catch (error) {
    return {
      cache: name,
      code: "preparation_cache_write_failed",
      reason: writeFailureReason(error),
    };
  }
  const bytes = payload.bytes.byteLength + PREPARATION_FILE_HEADER_BYTES;
  if (bytes > MAXIMUM_PREPARATION_CACHE_BYTES)
    return {
      cache: name,
      code: "preparation_cache_oversize",
      bytes,
      maximumBytes: MAXIMUM_PREPARATION_CACHE_BYTES,
    };
  return writePreparationManifest(root, name, payload);
}

/** Replaces a projection's single file with a payload whose size the caller already bounded. */
export async function writePreparationManifest(
  root: string,
  name: CacheName,
  payload: PreparationPayload,
): Promise<UnwrittenPreparationCache | null> {
  return writePreparationFiles(root, name, directoryParts, [
    { fileName: `${name}.cache`, payload },
  ]);
}

/** Stores shards, each under the digest that names it. */
export async function writePreparationShards(
  root: string,
  name: CacheName,
  payloads: readonly PreparationPayload[],
): Promise<UnwrittenPreparationCache | null> {
  return writePreparationFiles(
    root,
    name,
    shardDirectoryParts(name),
    payloads.map((payload) => ({ fileName: shardFileName(payload.digest), payload })),
  );
}

/**
 * Marks stored shards as in use at `now`, so that a concurrent writer's sweep, which removes only
 * shards older than its grace, leaves them. Returns the ones marked, without any that is no longer
 * stored; any other failure is thrown for the write to report.
 */
export async function touchPreparationShards(
  root: string,
  name: CacheName,
  digests: readonly string[],
  now: number,
): Promise<ReadonlySet<string>> {
  const marked = new Set<string>();
  if (digests.length === 0) return marked;
  const directory = await cacheDirectory(root, shardDirectoryParts(name));
  if (directory === null) return marked;
  const at = new Date(now);
  await forFilesTogether(digests, async (digest) => {
    try {
      await lutimes(resolve(directory, shardFileName(digest)), at, at);
      marked.add(digest);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  });
  return marked;
}

/**
 * Removes shards the current manifest does not name once they are older than `graceMs`: a younger
 * one may belong to a writer that has stored its shards but not yet replaced the manifest.
 */
export async function sweepUnreferencedShards(
  root: string,
  name: CacheName,
  referenced: readonly string[],
  now: number,
  graceMs: number,
): Promise<void> {
  const directory = await cacheDirectory(root, shardDirectoryParts(name)).catch(() => null);
  if (directory === null) return;
  const keep = new Set(referenced.map(shardFileName));
  const unnamed = (await readdir(directory, { withFileTypes: true }).catch(() => [])).filter(
    (entry) => entry.isFile() && /^[a-f0-9]{64}\.cache$/u.test(entry.name) && !keep.has(entry.name),
  );
  await forFilesTogether(unnamed, async ({ name: fileName }) => {
    const path = resolve(directory, fileName);
    const stats = await lstat(path).catch(() => null);
    if (stats !== null && now - stats.mtimeMs > graceMs)
      await rm(path, { force: true }).catch(() => undefined);
  });
}

/**
 * Projections that no query keeps any more. A query stopped keeping `concept-sidecars` once it
 * kept each concept file's read with its publication (pli_6dcbd9c3).
 */
const RETIRED_PREPARATION_CACHES = ["concept-sidecars"] as const;

/**
 * Removes what earlier builds stored of a retired projection, so that it does not stay on disk.
 * Like the other sweeps, a removal that fails is left to the next write.
 */
export async function sweepRetiredPreparationCaches(root: string): Promise<void> {
  const directory = await cacheDirectory(root, directoryParts).catch(() => null);
  if (directory === null) return;
  for (const name of RETIRED_PREPARATION_CACHES) {
    await rm(resolve(directory, `${name}.cache`), { force: true }).catch(() => undefined);
    const shards = resolve(directory, `${name}.shards`);
    const stats = await lstat(shards).catch(() => null);
    // A link is removed itself; what it points to is not the cache's.
    if (stats !== null)
      await rm(shards, { force: true, recursive: stats.isDirectory() }).catch(() => undefined);
  }
}

/**
 * A temporary file names the process writing it, so a write never removes one that a running
 * writer, in this process or another, still owns. Names without a process come from releases that
 * swept every temporary file unconditionally and never reported their writes; no writer creates
 * them any more, so they are swept as abandoned.
 */
export async function sweepAbandonedTemporaries(directory: string, name: CacheName): Promise<void> {
  const temporaryName = new RegExp(`^\\.${name}-(?:(\\d+)-)?[a-f0-9-]{36}\\.tmp$`, "u");
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const match = entry.isFile() ? temporaryName.exec(entry.name) : null;
    if (match === null) continue;
    if (match[1] !== undefined && isRunning(Number(match[1]))) continue;
    await rm(resolve(directory, entry.name), { force: true }).catch(() => undefined);
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists under another user; only ESRCH proves it has ended.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export function writeFailureReason(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (typeof code === "string") return code;
  return error instanceof Error ? error.name : "unknown";
}
