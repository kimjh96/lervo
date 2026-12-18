import type { BigIntStats } from "node:fs";

import { fileStamp, fileStampRacy } from "./file-stamp.js";
import {
  readRepositoryFile,
  repositoryFileSource,
  type RepositoryFileReading,
} from "./scanner-file-source.js";
import type { RepositorySource } from "./types.js";

/** Changes whenever a reading's fields or their meaning change, so older entries never load. */
const FILE_READ_CACHE_SCHEMA_VERSION = 1;

type FileReadEntry = [
  path: string,
  stamp: string,
  byteCount: number,
  contentHash: string,
  content: string | null,
  notText: RepositoryFileReading["notText"],
];

interface FileReadCacheSnapshot {
  schemaVersion: typeof FILE_READ_CACHE_SCHEMA_VERSION;
  entries: FileReadEntry[];
}

function validEntry(entry: unknown): entry is FileReadEntry {
  if (!Array.isArray(entry) || entry.length !== 6) return false;
  const [path, stamp, byteCount, contentHash, content, notText] = entry as unknown[];
  return (
    typeof path === "string" &&
    typeof stamp === "string" &&
    Number.isSafeInteger(byteCount) &&
    (byteCount as number) >= 0 &&
    typeof contentHash === "string" &&
    /^sha256:[a-f0-9]{64}$/u.test(contentHash) &&
    (content === null
      ? notText === "binary_content" || notText === "invalid_utf8"
      : typeof content === "string" && notText === null)
  );
}

/**
 * What earlier scans read from each unchanged file (ADR-0829). A file whose stat stamp still equals
 * the one recorded beside its reading is not reread; any other file is read and decided afresh.
 * A reading is recorded only once its file is older than the racy window, because an edit inside
 * that window can keep every stamped field. The cache never decides admission: every candidate
 * still goes through the same source decision, whether its reading came from disk or from here.
 */
export class RepositoryFileReadCache {
  private previous = new Map<string, FileReadEntry>();
  private current = new Map<string, FileReadEntry>();
  private changed = false;
  readonly statistics = { reused: 0, read: 0 };

  constructor(
    loaded: unknown,
    private readonly now: () => number,
  ) {
    const stored = loaded as Partial<FileReadCacheSnapshot> | null;
    this.changed = stored?.schemaVersion !== FILE_READ_CACHE_SCHEMA_VERSION;
    if (stored?.schemaVersion !== FILE_READ_CACHE_SCHEMA_VERSION) return;
    if (!Array.isArray(stored.entries)) {
      this.changed = true;
      return;
    }
    for (const entry of stored.entries) {
      if (!validEntry(entry) || this.previous.has(entry[0])) {
        this.previous.clear();
        this.changed = true;
        return;
      }
      this.previous.set(entry[0], entry);
    }
  }

  /** Starts one scan attempt; only files this attempt visits survive into the snapshot. */
  begin(): void {
    this.current = new Map();
    this.statistics.reused = 0;
    this.statistics.read = 0;
  }

  /** Decides one admitted candidate, reading its bytes only when its stamp moved. */
  async source(
    absolute: string,
    walked: BigIntStats,
    source: RepositorySource,
  ): Promise<RepositorySource | null> {
    const stamp = fileStamp(walked);
    const cached = this.previous.get(source.path);
    if (cached !== undefined && cached[1] === stamp && cached[2] === source.byteCount) {
      this.current.set(source.path, cached);
      this.statistics.reused++;
      return repositoryFileSource(source, {
        byteCount: cached[2],
        contentHash: cached[3],
        content: cached[4],
        notText: cached[5],
      });
    }
    const { reading, stats } = await readRepositoryFile(absolute, source);
    this.statistics.read++;
    if (!fileStampRacy(stats, this.now())) {
      this.current.set(source.path, [
        source.path,
        fileStamp(stats),
        reading.byteCount,
        reading.contentHash,
        reading.content,
        reading.notText,
      ]);
      this.changed = true;
    }
    return repositoryFileSource(source, reading);
  }

  /** The last attempt's inventory; null when it equals what was loaded, so nothing is written. */
  snapshot(): FileReadCacheSnapshot | null {
    if (!this.changed && this.current.size === this.previous.size) return null;
    return { schemaVersion: FILE_READ_CACHE_SCHEMA_VERSION, entries: [...this.current.values()] };
  }

  release(): void {
    this.previous.clear();
    this.current.clear();
  }
}
