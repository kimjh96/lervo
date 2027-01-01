import type { ReplacedScanSource } from "./kept-scan-index.js";
import type { PreparationCacheStore } from "./preparation-cache-shards.js";
import type { PreparedCorpusKey } from "./prepared-corpus.js";
import { repositoryFileSource } from "./scanner-file-source.js";
import {
  packedUnitIdentities,
  unitIdentities,
  validPackedUnits,
  type PackedUnitIdentity,
} from "./source-unit-cache.js";
import type {
  RepositorySource,
  RepositorySourceUnitIdentity,
  UnstoredPreparationCache,
} from "./types.js";

/** Changes whenever an entry's fields or their meaning change, so older entries never load. */
const PATCH_READINGS_SCHEMA_VERSION = 1;

type PackedReading = [
  byteCount: number,
  contentHash: string,
  sourceId: string,
  units: PackedUnitIdentity[],
];

function validReading(value: unknown): value is PackedReading {
  if (!Array.isArray(value) || value.length !== 4) return false;
  const [byteCount, contentHash, sourceId, units] = value as unknown[];
  return (
    Number.isSafeInteger(byteCount) &&
    (byteCount as number) >= 0 &&
    typeof contentHash === "string" &&
    /^sha256:[a-f0-9]{64}$/u.test(contentHash) &&
    typeof sourceId === "string" &&
    validPackedUnits(units)
  );
}

/**
 * The files, edited or new, that patches which stopped before their end had finished (ADR-0990): each was
 * read, found to be text a patch may replace, and extracted. The next patch takes them from here,
 * so a query stopped again and again still moves forward however many files were edited. Only a
 * stopped patch writes them, and the next corpus that is stored removes them.
 */
export class StoppedPatchReadings {
  /** One reading per path: the stamp of the bytes it was made from, and what they held. */
  private readings = new Map<string, { stamp: string; reading: PackedReading }>();
  private learned = false;

  constructor(
    private readonly cache: PreparationCacheStore,
    private readonly key: PreparedCorpusKey,
  ) {}

  private header() {
    return { schemaVersion: PATCH_READINGS_SCHEMA_VERSION, ...this.key };
  }

  /** Loads what earlier patches left under the same code and inputs; one bad entry drops them all. */
  async load(): Promise<void> {
    this.readings = new Map();
    const stored = await this.cache.read("patch-readings");
    const header = stored?.header as Partial<PreparedCorpusKey & { schemaVersion: unknown }> | null;
    if (
      stored === null ||
      header?.schemaVersion !== PATCH_READINGS_SCHEMA_VERSION ||
      header.build !== this.key.build ||
      header.inputs !== this.key.inputs
    )
      return;
    const readings = new Map<string, { stamp: string; reading: PackedReading }>();
    for (const [key, value] of stored.entries) {
      const [path, stamp, ...rest] = key.split("\0");
      if (path === undefined || stamp === undefined || rest.length > 0 || !validReading(value))
        return;
      readings.set(path, { stamp, reading: value });
    }
    this.readings = readings;
  }

  /**
   * A file as a patch that read the bytes `stamp` names finished it, or null when none did. `unread`
   * is its source before its bytes are known.
   */
  finished(unread: RepositorySource, stamp: string): ReplacedScanSource | null {
    const held = this.readings.get(unread.path);
    if (held?.stamp !== stamp || held.reading[2] !== unread.sourceId) return null;
    const [byteCount, contentHash, sourceId, units] = held.reading;
    return {
      source: repositoryFileSource(unread, { byteCount, contentHash, notText: null }),
      units: unitIdentities(sourceId, units),
    };
  }

  /** Records a file that passed every check of the patch and whose stamp vouches for its bytes. */
  record(
    source: RepositorySource & { contentHash: string },
    stamp: string,
    units: readonly RepositorySourceUnitIdentity[],
  ): void {
    this.readings.set(source.path, {
      stamp,
      reading: [source.byteCount, source.contentHash, source.sourceId, packedUnitIdentities(units)],
    });
    this.learned = true;
  }

  /**
   * Stores the readings once the preparation was stopped; writes nothing when this patch finished
   * no file that was not stored already. A stopped preparation has no result to report a failed
   * write in, so the cache store remembers it and the preparation records it (ADR-0838, item 4).
   */
  async keep(): Promise<void> {
    if (!this.learned) return;
    await this.cache.write([
      [
        "patch-readings",
        {
          header: this.header(),
          entries: [...this.readings].map(([path, { stamp, reading }]) => [
            `${path}\0${stamp}`,
            reading,
          ]),
        },
      ],
    ]);
  }

  /**
   * Removes what stopped patches left, once a stored corpus holds those files itself. A cache that
   * is not there or does not read is written too: that is how this preparation learns, and names in
   * its result, that a stopped patch could leave nothing there (ADR-0838, item 4). One that is
   * there and empty is written only where a record says that a stopped patch could not store it.
   */
  async empty(): Promise<UnstoredPreparationCache[]> {
    const stored = await this.cache.read("patch-readings");
    const empty = stored?.entries.length === 0;
    return this.cache.write([
      ["patch-readings", empty ? null : { header: this.header(), entries: [] }],
    ]);
  }
}
