import { canonicalJson, sha256 } from "./integrity.js";
import {
  extractUnits,
  extractUnitsWithOutcome,
  REPOSITORY_SOURCE_UNIT_BUILD,
} from "./repository-source-units.js";
import {
  packSourceUnits,
  unpackSourceUnits,
  validPackedUnits,
  type PackedSourceUnit,
  type ReadableSource,
} from "./source-unit-cache-codec.js";
import type {
  KeyedPreparationProjection,
  RepositoryKnowledgePolicy,
  RepositorySource,
  RepositorySourceUnit,
} from "./types.js";

interface ScanCoordinates {
  projectId: string;
  policy: RepositoryKnowledgePolicy;
  sourceUnitFailureMode?: "fail" | "file_only";
}

/** Changes whenever the packed units or their key change meaning, so older entries never load. */
const SOURCE_UNIT_CACHE_SCHEMA_VERSION = 2;

/** A source whose units a stored extraction can supply: its key needs no text. */
type KeyedSource = RepositorySource & { contentHash: string };

function sourceKey(source: KeyedSource): string {
  return sha256(
    JSON.stringify([
      source.sourceId,
      source.path,
      source.identityPath ?? null,
      source.kind,
      source.contentHash,
      source.byteCount,
    ]),
  );
}

function cacheable(source: RepositorySource): boolean {
  return source.classification === "ordinary" && source.kind !== "revision_metadata";
}

/** One preparation owns this projection. It never supplies source bytes or admission decisions. */
export class SourceUnitCache {
  private binding = "";
  private previous = new Map<string, PackedSourceUnit[]>();
  private current = new Map<string, PackedSourceUnit[]>();
  private changed = false;
  /** Set once this attempt stores an extraction: what a scan that stops still leaves to keep. */
  private extracted = false;
  readonly statistics = {
    reusedSources: 0,
    recomputedSources: 0,
    reusedUnits: 0,
    recomputedUnits: 0,
  };

  constructor(private loaded: KeyedPreparationProjection | null = null) {}

  begin(input: ScanCoordinates): (source: ReadableSource) => RepositorySourceUnit[] {
    this.binding = sha256(
      canonicalJson({
        projectId: input.projectId,
        policy: input.policy,
        build: REPOSITORY_SOURCE_UNIT_BUILD,
      }),
    );
    this.previous = new Map();
    this.current = new Map();
    this.extracted = false;
    Object.assign(this.statistics, {
      reusedSources: 0,
      recomputedSources: 0,
      reusedUnits: 0,
      recomputedUnits: 0,
    });
    const header = this.loaded?.header as { schemaVersion?: unknown; binding?: unknown } | null;
    this.changed =
      header?.schemaVersion !== SOURCE_UNIT_CACHE_SCHEMA_VERSION || header.binding !== this.binding;
    if (!this.changed && Array.isArray(this.loaded?.entries)) {
      for (const entry of this.loaded.entries as unknown[]) {
        if (
          !Array.isArray(entry) ||
          entry.length !== 2 ||
          typeof entry[0] !== "string" ||
          !/^sha256:[a-f0-9]{64}$/u.test(entry[0]) ||
          this.previous.has(entry[0]) ||
          !validPackedUnits(entry[1])
        ) {
          this.previous.clear();
          this.changed = true;
          break;
        }
        this.previous.set(entry[0], entry[1]);
      }
    }
    return (source) => {
      const stored = this.stored(source);
      if (stored !== null) return stored;
      if (!cacheable(source))
        return extractUnits(input.projectId, source, input.sourceUnitFailureMode);
      const { units, complete } = extractUnitsWithOutcome(
        input.projectId,
        source,
        input.sourceUnitFailureMode,
      );
      // A successful extraction is identical in strict and file-only mode. A fallback is never
      // cached, so switching back to strict mode still parses and rejects invalid source bytes.
      if (complete) {
        this.current.set(sourceKey(source), packSourceUnits(units));
        this.changed = true;
        this.extracted = true;
      }
      this.statistics.recomputedSources++;
      this.statistics.recomputedUnits += units.length;
      return units;
    };
  }

  /**
   * The units a stored extraction holds for `source` in the current scan, or null when none does.
   * It reads no text, so a source whose text was deferred (ADR-0831) needs its bytes only on a miss.
   */
  stored(source: KeyedSource): RepositorySourceUnit[] | null {
    if (!cacheable(source)) return null;
    const key = sourceKey(source);
    const cached = this.previous.get(key);
    if (cached === undefined || !cached.every((item) => item[6] <= source.byteCount)) return null;
    this.current.set(key, cached);
    this.statistics.reusedSources++;
    this.statistics.reusedUnits += cached.length;
    return unpackSourceUnits(source, cached);
  }

  /** Only the successful scan's inventory survives; unchanged observations cause no disk write. */
  snapshot(): KeyedPreparationProjection | null {
    if (!this.changed && this.current.size === this.previous.size) return null;
    return {
      header: { schemaVersion: SOURCE_UNIT_CACHE_SCHEMA_VERSION, binding: this.binding },
      entries: [...this.current],
    };
  }

  /**
   * What a scan that stopped before its end leaves (ADR-0838): every loaded extraction and every
   * one this attempt stored, because a source the attempt never reached may still be current. A
   * key names its source's path and bytes, so a kept entry is reused only for those bytes; only a
   * completed attempt's snapshot drops the entries no source reached. Null when the attempt stored
   * no extraction, so nothing is written.
   */
  abandonedSnapshot(): KeyedPreparationProjection | null {
    if (!this.extracted) return null;
    return {
      header: { schemaVersion: SOURCE_UNIT_CACHE_SCHEMA_VERSION, binding: this.binding },
      entries: [...new Map([...this.previous, ...this.current])],
    };
  }

  release(): void {
    this.loaded = null;
    this.previous.clear();
    this.current.clear();
  }
}
