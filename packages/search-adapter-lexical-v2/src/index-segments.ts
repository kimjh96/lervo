import { canonicalHash, type PreparedSearchCorpus, type SearchSourceInput } from "@lervo/search";

import { analyzeLexicalV2Field, type LexicalV2SourceField } from "./features.js";
import {
  isLexicalV2IndexSegment,
  LexicalV2SegmentBuilder,
  type LexicalV2IndexSegment,
} from "./index-segment.js";

const BUILD = "lexical-v2-index-segments-v1";
/** A segment is merged into the next larger one unless that one is at least this much larger. */
const SEGMENT_GROWTH = 2;
/** Stands for a segment's source that the corpus does not hold. */
export const NOT_HELD = -1;

/**
 * The stored index: `header` names its build, and each entry holds one segment under a hash of the
 * source keys in it. A key always determines its value, so a store can keep an unchanged segment
 * without writing it again.
 */
export interface LexicalV2IndexProjection {
  header: { build: string };
  entries: [key: string, segment: LexicalV2IndexSegment][];
}

/** A segment as one corpus uses it: the corpus source each of its sources is, or `NOT_HELD`. */
export interface PlacedSegment {
  segment: LexicalV2IndexSegment;
  sources: Int32Array;
}

interface StoredPart extends PlacedSegment {
  /** The stored key; undefined for a segment built now. */
  key: string | undefined;
  /** Exact terms of the sources the corpus holds, and of the others. */
  held: number;
  released: number;
}

function declaredKey(projectionKey: string): string {
  return `declared:${projectionKey}`;
}

function sourceKey(source: SearchSourceInput, projectionHash: string): string {
  return source.projectionKey === undefined
    ? canonicalHash({ path: source.path ?? null, projectionHash })
    : declaredKey(source.projectionKey);
}

/**
 * The inverted index of a corpus as segments that outlive a process. A corpus takes each source
 * it can from a stored segment and analyzes only the others, which become one new segment, so an
 * edit costs the edited sources. Segments are merged so that each is at least twice the next,
 * which keeps a search's segments few and spreads the cost of merging over the edits that caused
 * it. Texts are never stored.
 */
export class LexicalV2IndexSegments {
  private readonly stored = new Map<string, LexicalV2IndexSegment>();
  private readonly positions = new Map<string, { key: string; source: number }[]>();
  private parts: StoredPart[] = [];
  private readonly readable: boolean;
  readonly statistics = { reusedSources: 0, analyzedSources: 0 };

  constructor(loaded: unknown = null) {
    const projection = loaded as { header?: { build?: unknown }; entries?: unknown } | null;
    this.readable = projection?.header?.build === BUILD && Array.isArray(projection.entries);
    if (!this.readable) return;
    for (const entry of projection!.entries as unknown[]) {
      const [key, segment] = Array.isArray(entry) ? (entry as unknown[]) : [];
      if (typeof key !== "string" || !isLexicalV2IndexSegment(segment)) continue;
      this.stored.set(key, segment);
      segment.keys.forEach((name, source) => {
        const positions = this.positions.get(name);
        if (positions === undefined) this.positions.set(name, [{ key, source }]);
        else positions.push({ key, source });
      });
    }
  }

  /**
   * The projection hash held for a caller's projection key. It is held only for a source that a
   * search corpus preparation checked and hashed.
   */
  readonly recall = (projectionKey: string): string | undefined => {
    const position = this.positions.get(declaredKey(projectionKey))?.[0];
    return position === undefined
      ? undefined
      : this.stored.get(position.key)!.projectionHashes[position.source];
  };

  /**
   * The segments that together hold every source of a corpus, each source in one of them.
   * `fieldsOf` lists each source's fields.
   */
  place(
    corpus: Pick<PreparedSearchCorpus, "sources" | "indexSources">,
    fieldsOf: readonly (readonly LexicalV2SourceField[])[],
  ): readonly PlacedSegment[] {
    const placed = new Map<string, Int32Array>();
    const taken = new Set<{ key: string; source: number }>();
    const added = new LexicalV2SegmentBuilder();
    const addedSources: number[] = [];
    corpus.sources.forEach((source, corpusSource) => {
      const fields = fieldsOf[corpusSource]!;
      const projectionHash = corpus.indexSources[corpusSource]!.searchProjectionHash;
      const key = sourceKey(source, projectionHash);
      const position = this.positions.get(key)?.find((candidate) => {
        if (taken.has(candidate)) return false;
        const { fieldStarts } = this.stored.get(candidate.key)!;
        const count = fieldStarts[candidate.source + 1]! - fieldStarts[candidate.source]!;
        return count === fields.length;
      });
      if (position === undefined) {
        added.add(
          key,
          projectionHash,
          fields.map(({ value }) => analyzeLexicalV2Field(value)),
        );
        addedSources.push(corpusSource);
        return;
      }
      taken.add(position);
      let sources = placed.get(position.key);
      if (sources === undefined) {
        sources = new Int32Array(this.stored.get(position.key)!.keys.length).fill(NOT_HELD);
        placed.set(position.key, sources);
      }
      sources[position.source] = corpusSource;
    });
    this.statistics.reusedSources += taken.size;
    this.statistics.analyzedSources += addedSources.length;
    this.parts = [...placed].map(([key, sources]) =>
      storedPart(key, { segment: this.stored.get(key)!, sources }),
    );
    if (addedSources.length > 0)
      this.parts.push(
        storedPart(undefined, { segment: added.build(), sources: Int32Array.from(addedSources) }),
      );
    return this.parts;
  }

  /** What to store after `place`, or null when the stored segments already are it. */
  snapshot(): LexicalV2IndexProjection | null {
    const runs: StoredPart[][] = [];
    const size = (run: readonly StoredPart[]) => run.reduce((sum, part) => sum + part.held, 0);
    for (const part of this.parts.toSorted((left, right) => right.held - left.held)) {
      let run = [part];
      while (runs.length > 0 && size(runs.at(-1)!) < SEGMENT_GROWTH * size(run))
        run = [...runs.pop()!, ...run];
      runs.push(run);
    }
    const entries = runs.map((run): [string, LexicalV2IndexSegment] => {
      const [part] = run;
      if (run.length === 1 && part!.released <= part!.held)
        return [part!.key ?? segmentKey(part!.segment), part!.segment];
      const merged = new LexicalV2SegmentBuilder();
      for (const { segment, sources } of run)
        merged.addFrom(segment, (source) => sources[source] !== NOT_HELD);
      const segment = merged.build();
      return [segmentKey(segment), segment];
    });
    const unchanged =
      this.readable &&
      entries.length === this.stored.size &&
      entries.every(([key]) => this.stored.has(key));
    return unchanged ? null : { header: { build: BUILD }, entries };
  }
}

function segmentKey(segment: LexicalV2IndexSegment): string {
  return canonicalHash(segment.keys);
}

function storedPart(key: string | undefined, { segment, sources }: PlacedSegment): StoredPart {
  let held = 0;
  let released = 0;
  segment.lengths.forEach((length, source) => {
    if (sources[source] === NOT_HELD) released += length;
    else held += length;
  });
  return { key, segment, sources, held, released };
}
