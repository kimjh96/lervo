import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { deserialize, serialize } from "node:v8";

import { sha256 } from "./integrity.js";
import { readSafePublication } from "./repository-publication-files.js";
import type { PreparationCacheName, UnstoredPreparationCache } from "./types.js";

const directoryParts = [".lervo", "state", "knowledge", "indexes", "query-preparation"];
const MAXIMUM_CACHE_BYTES = 128 * 1024 * 1024;
type CacheName = PreparationCacheName;
const RUNTIME = `${process.versions.node}/${process.versions.unicode}/${process.versions.icu}`;

export function preparationCachePath(name: CacheName): string {
  return `${directoryParts.join("/")}/${name}.cache`;
}

/** A corrupt or unavailable projection is a miss, never a failed or incomplete source scan. */
export async function readPreparationCache(root: string, name: CacheName): Promise<unknown> {
  const bytes = await readSafePublication(root, preparationCachePath(name), MAXIMUM_CACHE_BYTES);
  if (bytes === null) return null;
  try {
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const split = buffer.indexOf(10);
    if (split !== 71) return null;
    const payload = buffer.subarray(split + 1);
    if (buffer.subarray(0, split).toString("ascii") !== sha256(payload)) return null;
    const envelope = deserialize(payload) as {
      schemaVersion?: unknown;
      runtime?: unknown;
      value?: unknown;
    } | null;
    return envelope?.schemaVersion === 2 && envelope.runtime === RUNTIME ? envelope.value : null;
  } catch {
    return null;
  }
}

async function cacheDirectory(root: string): Promise<string | null> {
  let path = resolve(root);
  const rootStats = await lstat(path);
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) return null;
  for (const part of directoryParts) {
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
 * Atomic replacement; a temporary file is owned by its writing process and swept by a later write
 * only once that process has ended. Returns
 * null once stored, or why the projection was not stored; the bound itself never moves.
 */
export async function writePreparationCache(
  root: string,
  name: CacheName,
  value: unknown,
): Promise<UnstoredPreparationCache | null> {
  let temporary: string | undefined;
  let handle;
  try {
    const payload = serialize({ schemaVersion: 2, runtime: RUNTIME, value });
    const bytes = payload.byteLength + 72;
    if (bytes > MAXIMUM_CACHE_BYTES)
      return {
        cache: name,
        code: "preparation_cache_oversize",
        bytes,
        maximumBytes: MAXIMUM_CACHE_BYTES,
      };
    const directory = await cacheDirectory(root);
    if (directory === null) return { cache: name, code: "preparation_cache_directory_unsafe" };
    await sweepAbandonedTemporaries(directory, name);
    temporary = resolve(directory, `.${name}-${process.pid}-${randomUUID()}.tmp`);
    handle = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    await handle.writeFile(`${sha256(payload)}\n`);
    await handle.writeFile(payload);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporary, resolve(directory, `${name}.cache`));
    return null;
  } catch (error) {
    // Persistence is optional: the fresh computation and its failure meanings stay intact.
    return {
      cache: name,
      code: "preparation_cache_write_failed",
      reason: writeFailureReason(error),
    };
  } finally {
    await handle?.close().catch(() => undefined);
    if (temporary !== undefined) await rm(temporary, { force: true }).catch(() => undefined);
  }
}

/**
 * A temporary file names the process writing it, so a write never removes one that a running
 * writer, in this process or another, still owns. Names without a process come from releases that
 * swept every temporary file unconditionally and never reported their writes; no writer creates
 * them any more, so they are swept as abandoned.
 */
async function sweepAbandonedTemporaries(directory: string, name: CacheName): Promise<void> {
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

function writeFailureReason(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (typeof code === "string") return code;
  return error instanceof Error ? error.name : "unknown";
}

/** Stores each computed projection in order; a projection that was not computed is skipped. */
export async function writePreparationCaches(
  root: string,
  projections: readonly (readonly [CacheName, unknown])[],
): Promise<UnstoredPreparationCache[]> {
  const unstored: UnstoredPreparationCache[] = [];
  for (const [name, value] of projections) {
    if (value === undefined || value === null) continue;
    const result = await writePreparationCache(root, name, value);
    if (result !== null) unstored.push(result);
  }
  return unstored;
}
