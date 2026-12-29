import { lstat, readdir, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import {
  cacheDirectory,
  replaceCacheFile,
  sweepAbandonedTemporaries,
  writeFailureReason,
} from "./preparation-cache-file.js";
import type { PreparationCacheStore, PreparationCacheTry } from "./preparation-cache-shards.js";
import type { PreparationCacheName, UnwrittenPreparationCache } from "./types.js";

/**
 * What stopped preparations could not store (ADR-0838, item 4). A preparation that ends reports it
 * in its result; one that a deadline or a failure stops has no result, so it leaves one file per
 * cache here. The folder is beside the caches' own and not in it, because theirs may be what is
 * broken.
 */
const directoryParts = [".lervo", "state", "knowledge", "stopped-preparation"];
const RECORD_SCHEMA_VERSION = 1;
const RECORD_SUFFIX = ".json";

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

/** One cache that the last preparation to try could not store before it was stopped. */
export interface StoppedPreparationRecord {
  /** When that preparation last tried to store it. */
  at: string;
  unstored: UnwrittenPreparationCache;
}

export interface StoppedPreparationRecords {
  records: StoppedPreparationRecord[];
  /** What could not be read as records, by its path in the repository, with why. */
  unread: { path: string; reason: string }[];
}

/** Why a record could not be written or removed. */
type RecordFailure =
  | { code: "preparation_cache_directory_unsafe" }
  | { code: "preparation_cache_write_failed"; reason: string };

/** What a process warning says when the records do not say what is true. */
const WARNING_TYPE = "LervoPreparationWarning";
const WARNINGS = {
  unrecorded: (cache: string, code: string, why: string) =>
    `Lervo could not record that a stopped preparation left the ${cache} cache unstored with ${code}${why}.`,
  unremoved: (record: string, why: string) =>
    `Lervo could not remove ${record}, which says that a stopped preparation left a cache unstored${why}. A later preparation tried that cache since.`,
};

/**
 * Runs one preparation and settles what `store` could not store. When it is stopped, each cache it
 * failed to store is recorded, each one it stored is forgotten, and the stop is thrown as it was.
 * When it ends, its result names what it failed to store, so each cache it tried is forgotten. It
 * says nothing of a cache it did not try, nor of what happened after its own try, so a record of
 * either stays.
 */
export async function settlingStoppedPreparation<T>(
  input: { root: string; store: PreparationCacheStore },
  prepare: () => Promise<T>,
): Promise<T> {
  const { root, store } = input;
  const prepared = await prepare().catch(async (error: unknown) => {
    const stored = new Map<PreparationCacheName, PreparationCacheTry>();
    for (const [cache, attempt] of store.tried()) {
      const { at, unstored } = attempt;
      if (unstored === null) stored.set(cache, attempt);
      else await record(root, { at: new Date(at).toISOString(), unstored });
    }
    await forget(root, stored);
    throw error;
  });
  await forget(root, store.tried());
  return prepared;
}

/** Never fails: the stop that is being thrown says more. A record that is not kept is warned of. */
async function record(root: string, stopped: StoppedPreparationRecord): Promise<void> {
  const { cache, code } = stopped.unstored;
  const warn = (failure: RecordFailure) =>
    warnOf(failure, (why) => WARNINGS.unrecorded(cache, code, why));
  try {
    const directory = await cacheDirectory(root, directoryParts);
    if (directory === null) return warn({ code: "preparation_cache_directory_unsafe" });
    await sweepAbandonedTemporaries(directory, cache);
    await replaceCacheFile(directory, cache, `${cache}${RECORD_SUFFIX}`, [
      `${JSON.stringify({ schemaVersion: RECORD_SCHEMA_VERSION, ...stopped })}\n`,
    ]);
  } catch (error) {
    warn(writeFailure(error));
  }
}

/**
 * Removes the records of these caches, except one of a later try than the given. It creates no
 * folder and follows no link, and it never fails the preparation: a record it cannot remove is
 * warned of, and whoever reads the records sees it.
 */
async function forget(
  root: string,
  tried: ReadonlyMap<PreparationCacheName, PreparationCacheTry>,
): Promise<void> {
  const folder = directoryParts.join("/");
  const warn = (record: string, failure: RecordFailure) =>
    warnOf(failure, (why) => WARNINGS.unremoved(record, why));
  try {
    const held = new Set(await readdir(resolve(root, folder)));
    const files = [...tried]
      .map(([cache, { at }]) => ({ file: `${cache}${RECORD_SUFFIX}`, at }))
      .filter(({ file }) => held.has(file));
    if (files.length === 0) return;
    const directory = await cacheDirectory(root, directoryParts);
    if (directory === null) return warn(folder, { code: "preparation_cache_directory_unsafe" });
    for (const { file, at } of files)
      try {
        // A record that holds no time tells of no later try, and this try tells how the cache is.
        const left = stoppedPreparationRecord(await readFile(resolve(directory, file), "utf8"));
        if (left !== null && Date.parse(left.at) > at) continue;
        await rm(resolve(directory, file));
      } catch (error) {
        // Another preparation that ended removed it first.
        if (writeFailureReason(error) !== "ENOENT") warn(`${folder}/${file}`, writeFailure(error));
      }
  } catch (error) {
    // Without a folder, or with something else in its place, no record is there to remove.
    if (!["ENOENT", "ENOTDIR"].includes(writeFailureReason(error)))
      warn(folder, writeFailure(error));
  }
}

const writeFailure = (error: unknown): RecordFailure => ({
  code: "preparation_cache_write_failed",
  reason: writeFailureReason(error),
});

function warnOf(failure: RecordFailure, text: (why: string) => string): void {
  const why = "reason" in failure ? ` (${failure.reason})` : "";
  process.emitWarning(text(why), { type: WARNING_TYPE, code: failure.code });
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

function validUnstored(value: unknown): value is UnwrittenPreparationCache {
  const unstored = value as (Partial<UnwrittenPreparationCache> & Record<string, unknown>) | null;
  if (typeof unstored?.cache !== "string" || !Object.hasOwn(CACHES, unstored.cache)) return false;
  switch (unstored.code) {
    case "preparation_cache_oversize":
      return Number.isSafeInteger(unstored.bytes) && Number.isSafeInteger(unstored.maximumBytes);
    case "preparation_cache_write_failed":
      return typeof unstored.reason === "string";
    case "preparation_cache_directory_unsafe":
      return true;
    default:
      return false;
  }
}
