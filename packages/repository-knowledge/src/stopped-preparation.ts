import { lstat, readdir, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import {
  cacheDirectory,
  replaceCacheFile,
  sweepAbandonedTemporaries,
  writeFailureReason,
} from "./preparation-cache-file.js";
import type { PreparationCacheStore } from "./preparation-cache-shards.js";
import type { PreparationCacheName, UnstoredPreparationCache } from "./types.js";

/**
 * What stopped preparations could not store (ADR-0838, item 4). A preparation that ends reports it
 * in its result; one that a deadline or a failure stops has no result, so it leaves one file per
 * cache here. The folder is beside the caches' own and not in it, because theirs may be what is
 * broken.
 */
const directoryParts = [".lervo", "state", "knowledge", "stopped-preparation"];
const RECORD_SCHEMA_VERSION = 1;
const RECORD_SUFFIX = ".json";

/** The caches a query and a lint both keep; a lint that ends vouches for no other. */
export const SCAN_CACHES: readonly PreparationCacheName[] = ["file-reads", "source-units"];

/** Every cache a record may name; a new cache fails the type check here. */
const CACHES: Record<PreparationCacheName, true> = {
  "file-reads": true,
  "source-units": true,
  ranker: true,
  "scan-index": true,
  corpus: true,
  "corpus-witness": true,
  "patch-readings": true,
  "author-histories": true,
  "document-revisions": true,
};
export const EVERY_CACHE = Object.keys(CACHES) as readonly PreparationCacheName[];

/** One cache that the last preparation to try could not store before it was stopped. */
export interface StoppedPreparationRecord {
  /** When that preparation was stopped. */
  at: string;
  unstored: UnstoredPreparationCache;
}

export interface StoppedPreparationRecords {
  records: StoppedPreparationRecord[];
  /** What could not be read as records, by its path in the repository, with why. */
  unread: { path: string; reason: string }[];
}

/**
 * Runs one preparation and settles what `store` could not store. When it is stopped, each cache it
 * failed to store is recorded, each one it stored is forgotten, and the stop is thrown as it was.
 * When it ends, its result names its own failures, so what earlier stops left of the caches it
 * `keeps` is forgotten.
 */
export async function settlingStoppedPreparation<T>(
  input: {
    root: string;
    store: PreparationCacheStore;
    keeps: readonly PreparationCacheName[];
    now: () => number;
  },
  prepare: () => Promise<T>,
): Promise<T> {
  const prepared = await prepare().catch(async (error: unknown) => {
    const stored: PreparationCacheName[] = [];
    for (const [cache, unstored] of input.store.tried()) {
      if (unstored === null) stored.push(cache);
      else await record(input.root, { at: new Date(input.now()).toISOString(), unstored });
    }
    await forget(input.root, stored);
    throw error;
  });
  await forget(input.root, input.keeps);
  return prepared;
}

/** Never fails: the stop that is being thrown says more. A record that is not kept is warned of. */
async function record(root: string, stopped: StoppedPreparationRecord): Promise<void> {
  const { cache, code } = stopped.unstored;
  let failure: { code: UnstoredPreparationCache["code"]; reason?: string };
  try {
    const directory = await cacheDirectory(root, directoryParts);
    if (directory !== null) {
      await sweepAbandonedTemporaries(directory, cache);
      await replaceCacheFile(directory, cache, `${cache}${RECORD_SUFFIX}`, [
        `${JSON.stringify({ schemaVersion: RECORD_SCHEMA_VERSION, ...stopped })}\n`,
      ]);
      return;
    }
    failure = { code: "preparation_cache_directory_unsafe" };
  } catch (error) {
    failure = { code: "preparation_cache_write_failed", reason: writeFailureReason(error) };
  }
  const why = failure.reason === undefined ? "" : ` (${failure.reason})`;
  process.emitWarning(
    `Lervo could not record that a stopped preparation left the ${cache} cache unstored with ${code}${why}.`,
    { type: "LervoPreparationWarning", code: failure.code },
  );
}

/**
 * Removes the records of these caches. It creates no folder and follows no link. A record it cannot
 * remove stays, and whoever reads the records still sees it.
 */
async function forget(root: string, caches: readonly PreparationCacheName[]): Promise<void> {
  const folder = resolve(root, ...directoryParts);
  const held = new Set(await readdir(folder).catch(() => []));
  const files = caches.map((cache) => `${cache}${RECORD_SUFFIX}`).filter((file) => held.has(file));
  if (files.length === 0) return;
  const directory = await cacheDirectory(root, directoryParts).catch(() => null);
  if (directory === null) return;
  for (const file of files)
    await rm(resolve(directory, file), { force: true }).catch(() => undefined);
}

/** What stopped preparations left. Only a folder that is not there means that none left anything. */
export async function readStoppedPreparationRecords(
  root: string,
): Promise<StoppedPreparationRecords> {
  const folder = directoryParts.join("/");
  const found: StoppedPreparationRecords = { records: [], unread: [] };
  let files: string[];
  try {
    if ((await lstat(resolve(root, folder))).isSymbolicLink())
      return { records: [], unread: [{ path: folder, reason: "linked" }] };
    files = (await readdir(resolve(root, folder))).filter((name) => name.endsWith(RECORD_SUFFIX));
  } catch (error) {
    const reason = writeFailureReason(error);
    return reason === "ENOENT" ? found : { records: [], unread: [{ path: folder, reason }] };
  }
  for (const file of files.sort()) {
    const path = `${folder}/${file}`;
    let text: string;
    try {
      text = await readFile(resolve(root, path), "utf8");
    } catch (error) {
      const reason = writeFailureReason(error);
      // A preparation that ended between the listing and this read removed it.
      if (reason !== "ENOENT") found.unread.push({ path, reason });
      continue;
    }
    const stopped = stoppedPreparationRecord(text);
    if (stopped === null) found.unread.push({ path, reason: "invalid" });
    else found.records.push(stopped);
  }
  return found;
}

/** The record this text holds, or null when it is not one that this release writes. */
function stoppedPreparationRecord(text: string): StoppedPreparationRecord | null {
  let value: Partial<StoppedPreparationRecord & { schemaVersion: unknown }> | null;
  try {
    value = JSON.parse(text) as typeof value;
  } catch {
    return null;
  }
  const { at, unstored } = value ?? {};
  return value?.schemaVersion === RECORD_SCHEMA_VERSION &&
    typeof at === "string" &&
    !Number.isNaN(Date.parse(at)) &&
    validUnstored(unstored)
    ? { at, unstored }
    : null;
}

function validUnstored(value: unknown): value is UnstoredPreparationCache {
  const unstored = value as (Partial<UnstoredPreparationCache> & Record<string, unknown>) | null;
  if (typeof unstored?.cache !== "string" || !Object.hasOwn(CACHES, unstored.cache)) return false;
  switch (unstored.code) {
    case "preparation_cache_oversize":
      return Number.isSafeInteger(unstored.bytes) && Number.isSafeInteger(unstored.maximumBytes);
    case "preparation_cache_write_failed":
      return typeof unstored.reason === "string";
    case "preparation_cache_directory_unsafe":
    case "preparation_cache_history_moved":
      return true;
    default:
      return false;
  }
}
