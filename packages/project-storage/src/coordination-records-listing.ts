import { lstat } from "node:fs/promises";

/** One record of a collection as a listing read it. */
export interface ListedRecordContent {
  readonly recordId: string;
  readonly content: string;
  readonly contentHash: string;
}

/** How many collection directories a process keeps a listing of; the oldest goes first. */
const MAXIMUM_KEPT_LISTINGS = 32;
/**
 * How long a directory must have stood unchanged before its listing is kept. A change within the
 * same timestamp tick as the listing would leave the directory's time as it was; two seconds
 * covers the coarsest tick of a filesystem Lervo may keep its coordination home on.
 */
const SETTLED_NANOSECONDS = 2_000_000_000n;

interface KeptListing {
  readonly version: string;
  readonly records: readonly ListedRecordContent[];
}

/**
 * The last listing of each collection directory, kept while the directory is unchanged. Every
 * hook of every session lists the workspaces collection, which keeps every generation ever
 * recorded, so reading each record again on every call made the hook's time grow with the
 * repository's history (pli_e25a5a25). Every writer of a collection replaces a record by a rename
 * into its directory or removes it by an unlink, and both move the directory's modification time,
 * so an unchanged modification time means unchanged records. The change time is no sign: every
 * process that initializes the home sets the directory's mode again, which moves it every few
 * seconds. Nothing in Lervo writes a record in place; a record edited in place by hand is seen at
 * the directory's next change.
 */
const kept = new Map<string, KeptListing>();

/**
 * The records of the collection at `directory`: the kept listing while the directory is
 * unchanged, or what `read` reads, which is kept once the directory has settled.
 */
export async function listedRecordContents(
  directory: string,
  read: () => Promise<ListedRecordContent[]>,
): Promise<readonly ListedRecordContent[]> {
  // Taken before the directory's time, so a change after it is never older than this.
  const listedAt = BigInt(Date.now()) * 1_000_000n;
  const info = await lstat(directory, { bigint: true });
  const version = `${info.dev}:${info.ino}:${info.mtimeNs}`;
  const listing = kept.get(directory);
  if (listing?.version === version) return listing.records;
  kept.delete(directory);
  const records = await read();
  if (listedAt - info.mtimeNs >= SETTLED_NANOSECONDS) {
    if (kept.size >= MAXIMUM_KEPT_LISTINGS) kept.delete(kept.keys().next().value!);
    kept.set(directory, { version, records });
  }
  return records;
}
