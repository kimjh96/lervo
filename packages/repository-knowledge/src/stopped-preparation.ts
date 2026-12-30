import { lstat, readdir, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { messageText } from "@lervo/message-catalog";

import {
  cacheDirectory,
  replaceCacheFile,
  sweepAbandonedTemporaries,
  writeFailureReason,
} from "./preparation-cache-file.js";
import type { PreparationCacheStore } from "./preparation-cache-shards.js";
import type { PreparationCacheName, UnwrittenPreparationCache } from "./types.js";

/**
 * What stopped preparations could not store (ADR-0838, item 4). A preparation that ends reports it
 * in its result; one that a deadline or a failure stops has no result, and a hook's snapshot has
 * nobody to give it to, so each leaves one file per cache here. The folder is beside the caches'
 * own and not in it, because theirs may be what is broken.
 *
 * Preparations overlap and hold no lock. A file is named after its cache and the time of the try,
 * is never written over, and is removed only by a try later than its name says, so whatever order
 * they end in, the last failure stays.
 */
const directoryParts = [".lervo", "state", "knowledge", "stopped-preparation"];
const RECORD_SCHEMA_VERSION = 1;
const RECORD_SUFFIX = ".json";
const RECORD_NAME = /^(?<cache>[a-z-]+)\.(?<at>\d+)\.json$/u;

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
  "document-facts": true,
};

/** One cache that the last preparation to try could not store, and had no result to name it in. */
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

/**
 * Where a preparation that ends says what it could not store: in a record here, or in its result
 * alone. Only a command whose output names it to whoever ran it says "result". Every other caller
 * drops that part of a result, as a hook, the resident, and knowledge maintenance do.
 */
export type UnstoredPreparationReport = "result" | "record";

/** What a process warning says when the records do not say what is true. */
const WARNING_TYPE = "LervoPreparationWarning";
/** What the warnings are given when the code alone says why. */
const NO_REASON = "none";

/**
 * Runs one preparation and settles what `store` could not store. When it is stopped, each cache it
 * failed to store is recorded, and the stop is thrown as it was; when it ends, they are recorded too
 * unless `unstoredTo` says that its result is shown. Either way each cache it tried tells how
 * that cache is now, so the records of earlier tries go. It says nothing of a cache it did not try,
 * nor of what came after its own try.
 */
export async function settlingStoppedPreparation<T>(
  input: {
    root: string;
    store: Pick<PreparationCacheStore, "tried">;
    unstoredTo?: UnstoredPreparationReport | undefined;
  },
  prepare: () => Promise<T>,
): Promise<T> {
  const { root, store } = input;
  const prepared = await prepare().catch(async (error: unknown) => {
    await recordUnstoredPreparation(input);
    throw error;
  });
  if (input.unstoredTo === "result")
    await forgetEarlier(root, new Map([...store.tried()].map(([cache, { at }]) => [cache, at])));
  else await recordUnstoredPreparation(input);
  return prepared;
}

/** Records each cache that `store` tried and failed to store. */
async function recordUnstoredPreparation(input: {
  root: string;
  store: Pick<PreparationCacheStore, "tried">;
}): Promise<void> {
  const told = new Map<PreparationCacheName, number>();
  for (const [cache, { at, unstored }] of input.store.tried())
    if (unstored === null || (await record(input.root, at, unstored))) told.set(cache, at);
  await forgetEarlier(input.root, told);
}

/**
 * Whether the record was kept. It never fails: the stop that is being thrown says more. A record
 * that is not kept is warned of.
 */
async function record(
  root: string,
  at: number,
  unstored: UnwrittenPreparationCache,
): Promise<boolean> {
  const { cache, code } = unstored;
  const warn = (failure: RecordFailure) => {
    warnOf(failure, (reason) =>
      messageText("preparation.stoppedUnrecorded", { cache, code, reason }),
    );
    return false;
  };
  try {
    const directory = await cacheDirectory(root, directoryParts);
    if (directory === null) return warn({ code: "preparation_cache_directory_unsafe" });
    await sweepAbandonedTemporaries(directory, cache);
    await replaceCacheFile(directory, cache, `${cache}.${at}${RECORD_SUFFIX}`, [
      `${JSON.stringify({ schemaVersion: RECORD_SCHEMA_VERSION, unstored })}\n`,
    ]);
    return true;
  } catch (error) {
    return warn(writeFailure(error));
  }
}

/**
 * Removes the records of tries before the given time of each cache. It creates no folder and
 * follows no link, and it never fails the preparation: a record it cannot remove is warned of, and
 * whoever reads the records sees it.
 */
async function forgetEarlier(
  root: string,
  tried: ReadonlyMap<PreparationCacheName, number>,
): Promise<void> {
  const folder = directoryParts.join("/");
  const warn = (record: string, failure: RecordFailure) =>
    warnOf(failure, (reason) => messageText("preparation.stoppedUnremoved", { record, reason }));
  try {
    const earlier = (await readdir(resolve(root, folder))).filter((file) => {
      const named = recordNamed(file);
      return named !== null && named.at < (tried.get(named.cache) ?? 0);
    });
    if (earlier.length === 0) return;
    const directory = await cacheDirectory(root, directoryParts);
    if (directory === null) return warn(folder, { code: "preparation_cache_directory_unsafe" });
    for (const file of earlier)
      await rm(resolve(directory, file), { force: true }).catch((error: unknown) =>
        warn(`${folder}/${file}`, writeFailure(error)),
      );
  } catch (error) {
    // Without a folder, or with something else in its place, no record is there to remove.
    if (!["ENOENT", "ENOTDIR"].includes(writeFailureReason(error)))
      warn(folder, writeFailure(error));
  }
}

/** The cache and the time of the try a record's name says, or null when it is no record's name. */
function recordNamed(file: string): { cache: PreparationCacheName; at: number } | null {
  const { cache = "", at } = RECORD_NAME.exec(file)?.groups ?? {};
  const time = new Date(Number(at)).getTime();
  return Object.hasOwn(CACHES, cache) && !Number.isNaN(time)
    ? { cache: cache as PreparationCacheName, at: time }
    : null;
}

const writeFailure = (error: unknown): RecordFailure => ({
  code: "preparation_cache_write_failed",
  reason: writeFailureReason(error),
});

function warnOf(failure: RecordFailure, text: (reason: string) => string): void {
  const reason = "reason" in failure ? failure.reason : NO_REASON;
  process.emitWarning(text(reason), { type: WARNING_TYPE, code: failure.code });
}

/**
 * The last recorded failure to store each cache. Only a folder that is not there
 * means that none left anything.
 */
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
  const latest = new Map<PreparationCacheName, { path: string; at: number }>();
  for (const file of files.sort()) {
    const path = `${folder}/${file}`;
    const named = recordNamed(file);
    if (named === null) found.unread.push({ path, reason: "invalid" });
    else if (named.at >= (latest.get(named.cache)?.at ?? 0))
      latest.set(named.cache, { path, at: named.at });
  }
  for (const [cache, { path, at }] of latest) {
    let text: string;
    try {
      text = await readFile(resolve(root, path), "utf8");
    } catch (error) {
      const reason = writeFailureReason(error);
      // A later try that was settled between the listing and this read removed it.
      if (reason !== "ENOENT") found.unread.push({ path, reason });
      continue;
    }
    const unstored = unstoredIn(text);
    if (unstored?.cache !== cache) found.unread.push({ path, reason: "invalid" });
    else found.records.push({ at: new Date(at).toISOString(), unstored });
  }
  return found;
}

/** What this record says was not stored, or null when it is not one that this release writes. */
function unstoredIn(text: string): UnwrittenPreparationCache | null {
  let value: { schemaVersion?: unknown; unstored?: unknown } | null;
  try {
    value = JSON.parse(text) as typeof value;
  } catch {
    return null;
  }
  return value?.schemaVersion === RECORD_SCHEMA_VERSION && validUnstored(value.unstored)
    ? value.unstored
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
