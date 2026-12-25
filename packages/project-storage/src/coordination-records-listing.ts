/** One record of a collection as a listing read it. */
export interface ListedRecordContent {
  readonly recordId: string;
  readonly content: string;
  readonly contentHash: string;
}

/** A record file as its owner inspected it, before its bytes are read. */
export interface InspectedRecordFile {
  /** Every attribute of the file that a change of its bytes, mode, or identity moves. */
  readonly version: string;
  /** The later of the file's modification and change times, in nanoseconds. */
  readonly changedAtNs: bigint;
  /** Reads the file's bytes. */
  read(): Promise<{ readonly content: string; readonly contentHash: string }>;
}

/**
 * A listing of the collection at `directory`: `all` of its records, or the `unsettled` ones. Each
 * is kept on its own, so a process that takes both never drops what the other one kept.
 */
export interface RecordListing {
  readonly directory: string;
  readonly listing: "all" | "unsettled";
}

/** How many listings a process keeps record contents of; the oldest goes first. */
const MAXIMUM_KEPT_LISTINGS = 32;
/**
 * How long a record file must have stood unchanged before its contents are kept. A change within
 * the same timestamp tick as the read could leave every time of the file as it was; two seconds
 * covers the coarsest tick of a filesystem Lervo may keep its coordination home on.
 */
const SETTLED_NANOSECONDS = 2_000_000_000n;

interface KeptRecord {
  readonly version: string;
  readonly record: ListedRecordContent;
}

/**
 * The contents of each listed record file, kept per listing while the file is
 * unchanged. Every hook of every session lists the workspaces collection, which keeps every
 * generation ever recorded, so reading and hashing each record again on every call made the hook's
 * time grow with the repository's history (pli_e25a5a25). Each call still inspects every file, so
 * a record whose mode became unsafe or whose bytes were edited in place is refused or read again
 * exactly as a read of it would be; only the bytes of a file whose version is unchanged are reused.
 * A listing keeps only the records it last found, so a removed record is dropped.
 */
const kept = new Map<string, ReadonlyMap<string, KeptRecord>>();

/**
 * The contents of the records `recordIds` names in the collection of `source`. `inspect` checks
 * a record file and gives its version, or null when it is gone; it throws for an unsafe file, so
 * a listing fails exactly where a read of that record fails.
 */
export async function listedRecordContents(
  source: RecordListing,
  recordIds: readonly string[],
  inspect: (recordId: string) => Promise<InspectedRecordFile | null>,
): Promise<ListedRecordContent[]> {
  // Taken before any file is inspected, so a change after it is never older than this.
  const listedAt = BigInt(Date.now()) * 1_000_000n;
  const key = `${source.listing}\u0000${source.directory}`;
  const previous = kept.get(key);
  const next = new Map<string, KeptRecord>();
  const listed = await Promise.all(
    recordIds.map(async (recordId): Promise<ListedRecordContent | null> => {
      const file = await inspect(recordId);
      if (file === null) return null;
      const earlier = previous?.get(recordId);
      if (earlier?.version === file.version) {
        next.set(recordId, earlier);
        return earlier.record;
      }
      const record = { recordId, ...(await file.read()) };
      if (listedAt - file.changedAtNs >= SETTLED_NANOSECONDS)
        next.set(recordId, { version: file.version, record });
      return record;
    }),
  );
  kept.delete(key);
  if (kept.size >= MAXIMUM_KEPT_LISTINGS) kept.delete(kept.keys().next().value!);
  kept.set(key, next);
  return listed.filter((record): record is ListedRecordContent => record !== null);
}
