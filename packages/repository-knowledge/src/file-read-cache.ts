import type { BigIntStats } from "node:fs";

import { fileStamp, fileStampRacy } from "./file-stamp.js";
import {
  readObservedSourceText,
  readRepositoryFile,
  repositoryFileSource,
  repositoryFileVerdict,
  type RepositoryFileVerdict,
} from "./scanner-file-source.js";
import type { KeyedPreparationProjection, RepositorySource } from "./types.js";

/** Changes whenever a verdict's fields or their meaning change, so older entries never load. */
const FILE_READ_CACHE_SCHEMA_VERSION = 3;

type FileVerdictValue = [
  byteCount: number,
  contentHash: string,
  notText: RepositoryFileVerdict["notText"],
];

function validValue(value: unknown): value is FileVerdictValue {
  if (!Array.isArray(value) || value.length !== 3) return false;
  const [byteCount, contentHash, notText] = value as unknown[];
  return (
    Number.isSafeInteger(byteCount) &&
    (byteCount as number) >= 0 &&
    typeof contentHash === "string" &&
    /^sha256:[a-f0-9]{64}$/u.test(contentHash) &&
    (notText === null || notText === "binary_content" || notText === "invalid_utf8")
  );
}

/** A path and its stat stamp: the bytes they name never change, so neither does the verdict. */
function entryKey(path: string, stamp: string): string {
  return `${path}\0${stamp}`;
}

function entryPath(key: string): string {
  return key.slice(0, key.indexOf("\0"));
}

/**
 * What earlier scans decided from each unchanged file (ADR-0829, ADR-0831). A file whose stat stamp
 * still equals the one in its key is not reread: it is decided again from the stored verdict, and
 * a text source is returned `deferred`, without its text. Any other file is read and decided
 * afresh. A verdict is recorded only once its file is older than the racy window, because an edit
 * inside that window can keep every stamped field. The cache never decides admission: every
 * candidate still goes through the same source decision, whether its verdict came from disk or
 * from here.
 */
export class RepositoryFileReadCache {
  private previous = new Map<string, FileVerdictValue>();
  private current = new Map<string, FileVerdictValue>();
  /** The key each deferred source of this attempt was decided from. */
  private deferred = new Map<string, string>();
  private changed = false;
  /** Set once a verdict is recorded or forgotten: what a scan that stops still leaves to keep. */
  private learned = false;
  readonly statistics = { reused: 0, read: 0 };

  constructor(
    loaded: KeyedPreparationProjection | null,
    private readonly now: () => number,
    /**
     * Whether the caller needs the text of these bytes from the scan. Then the file is read even
     * when its stamp has not moved, and its verdict is made from what was read.
     */
    private readonly needsText: (path: string, contentHash: string) => boolean = () => false,
  ) {
    const header = loaded?.header as { schemaVersion?: unknown } | null | undefined;
    this.changed = header?.schemaVersion !== FILE_READ_CACHE_SCHEMA_VERSION;
    if (this.changed || !Array.isArray(loaded?.entries)) {
      this.changed = true;
      return;
    }
    for (const entry of loaded.entries as unknown[]) {
      const [key, value] = Array.isArray(entry) ? (entry as unknown[]) : [];
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof key !== "string" ||
        !key.includes("\0") ||
        this.previous.has(key) ||
        !validValue(value)
      ) {
        this.previous.clear();
        this.changed = true;
        return;
      }
      this.previous.set(key, value);
    }
  }

  /** Starts one scan attempt; only files this attempt visits survive into the snapshot. */
  begin(): void {
    this.current = new Map();
    this.deferred = new Map();
    this.statistics.reused = 0;
    this.statistics.read = 0;
  }

  /** Decides one admitted candidate, reading its bytes when its stamp moved or its text is needed. */
  async source(
    absolute: string,
    walked: BigIntStats,
    source: RepositorySource,
  ): Promise<RepositorySource> {
    const key = entryKey(source.path, fileStamp(walked));
    const cached = this.previous.get(key);
    if (
      cached !== undefined &&
      cached[0] === source.byteCount &&
      (cached[2] !== null || !this.needsText(source.path, cached[1]))
    ) {
      this.current.set(key, cached);
      this.deferred.set(source.path, key);
      this.statistics.reused++;
      return repositoryFileSource(source, {
        byteCount: cached[0],
        contentHash: cached[1],
        notText: cached[2],
      });
    }
    const { reading, stats } = await readRepositoryFile(absolute, source);
    this.statistics.read++;
    const verdict = repositoryFileVerdict(reading);
    if (!fileStampRacy(stats, this.now())) {
      const readKey = entryKey(source.path, fileStamp(stats));
      const known = this.previous.get(readKey);
      this.current.set(readKey, [verdict.byteCount, verdict.contentHash, verdict.notText]);
      if (
        known === undefined ||
        known[0] !== verdict.byteCount ||
        known[1] !== verdict.contentHash ||
        known[2] !== verdict.notText
      ) {
        this.changed = true;
        this.learned = true;
      }
    }
    return repositoryFileSource(source, verdict, reading.content ?? undefined);
  }

  /**
   * Reads a deferred source's text where the scan needs it, checked against the stored hash. Bytes
   * that no longer match mean the stamp kept an edit: the verdict is forgotten before the failure
   * reaches the scan, so the scan's next attempt reads the file afresh instead of failing again.
   */
  async text(repositoryRoot: string, source: RepositorySource): Promise<string> {
    try {
      return await readObservedSourceText(repositoryRoot, source);
    } catch (error) {
      const key = this.deferred.get(source.path);
      if (key !== undefined) {
        this.previous.delete(key);
        this.current.delete(key);
        this.changed = true;
        this.learned = true;
      }
      throw error;
    }
  }

  /** The last attempt's inventory; null when it equals what was loaded, so nothing is written. */
  snapshot(): KeyedPreparationProjection | null {
    if (!this.changed && this.current.size === this.previous.size) return null;
    return {
      header: { schemaVersion: FILE_READ_CACHE_SCHEMA_VERSION },
      entries: [...this.current],
    };
  }

  /**
   * What a scan that stopped before its end leaves (ADR-0838): each path keeps one verdict, the one
   * this attempt recorded when it has one and the loaded one otherwise, because a path the attempt
   * never reached may still be current. Only a completed attempt's snapshot drops unvisited paths.
   * Null when no attempt of this cache recorded or forgot a verdict, so nothing is written.
   */
  abandonedSnapshot(): KeyedPreparationProjection | null {
    if (!this.learned) return null;
    const byPath = new Map<string, [string, FileVerdictValue]>();
    for (const entry of [...this.previous, ...this.current]) byPath.set(entryPath(entry[0]), entry);
    return {
      header: { schemaVersion: FILE_READ_CACHE_SCHEMA_VERSION },
      entries: [...byPath.values()],
    };
  }

  release(): void {
    this.previous.clear();
    this.current.clear();
    this.deferred.clear();
  }
}
