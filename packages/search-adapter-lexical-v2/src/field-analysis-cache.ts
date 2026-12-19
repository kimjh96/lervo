import { canonicalHash, type SearchSourceInput } from "@lervo/search";

import {
  analyzeLexicalV2Field,
  lexicalV2SourceFields,
  type LexicalV2IndexedField,
} from "./features.js";

type Frequencies = ReadonlyMap<string, number>;
type Analysis = [exact: Frequencies, identifiers: Frequencies];
type SourceAnalysis = [projectionHash: string, fields: Analysis[]];
const BUILD = "lexical-v2-field-analysis-v3";

function validFrequencies(value: unknown): value is Frequencies {
  if (!(value instanceof Map)) return false;
  for (const [term, count] of value) {
    if (typeof term !== "string" || term.length === 0 || !Number.isSafeInteger(count) || count < 1)
      return false;
  }
  return true;
}

function validSourceAnalysis(value: unknown): value is SourceAnalysis {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === "string" &&
    Array.isArray(value[1]) &&
    (value[1] as unknown[]).every(
      (analysis) =>
        Array.isArray(analysis) &&
        analysis.length === 2 &&
        validFrequencies(analysis[0]) &&
        validFrequencies(analysis[1]),
    )
  );
}

/**
 * A keyed field-analysis projection: `header` names the analysis build, and each entry holds one
 * source's search projection hash and the frequencies of its fields. A caller's projection key
 * keys a source that has one; the hash of its path and projection keys any other. A key always
 * determines its value, so a store can keep an unchanged entry without writing it again.
 */
export interface LexicalV2FieldAnalysisProjection {
  header: { build: string };
  entries: [key: string, analysis: SourceAnalysis][];
}

/** Input-bound token frequencies only; normalized document bodies are never persisted. */
export class LexicalV2FieldAnalysisCache {
  private readonly previous = new Map<string, unknown>();
  private readonly current = new Map<string, SourceAnalysis>();
  private readonly checked = new Map<string, SourceAnalysis | null>();
  private changed = false;
  readonly statistics = { reusedFields: 0, analyzedFields: 0 };

  constructor(loaded: unknown = null) {
    const snapshot = loaded as { header?: { build?: unknown }; entries?: unknown } | null;
    if (snapshot?.header?.build !== BUILD || !Array.isArray(snapshot.entries)) {
      this.changed = true;
      return;
    }
    for (const entry of snapshot.entries) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== "string" ||
        this.previous.has(entry[0])
      ) {
        this.previous.clear();
        this.changed = true;
        return;
      }
      this.previous.set(entry[0], entry[1]);
    }
  }

  private held(key: string): SourceAnalysis | undefined {
    const current = this.current.get(key);
    if (current !== undefined) return current;
    let checked = this.checked.get(key);
    if (checked === undefined) {
      const previous = this.previous.get(key);
      checked = validSourceAnalysis(previous) ? previous : null;
      this.checked.set(key, checked);
    }
    return checked ?? undefined;
  }

  /**
   * The projection hash this cache holds for a caller's projection key. It holds one only for a
   * source that a search corpus preparation checked and hashed.
   */
  readonly recall = (projectionKey: string): string | undefined =>
    this.held(declaredKey(projectionKey))?.[0];

  /** Analyzes a source that a search corpus preparation checked, reusing a held analysis. */
  fields(source: SearchSourceInput, projectionHash: string): LexicalV2IndexedField[] {
    const fields = lexicalV2SourceFields(source);
    const key =
      source.projectionKey === undefined
        ? canonicalHash({ path: source.path ?? null, projectionHash })
        : declaredKey(source.projectionKey);
    const held = this.held(key);
    if (held !== undefined && held[1].length === fields.length) {
      this.current.set(key, held);
      this.statistics.reusedFields += fields.length;
      return fields.map(({ name, value, weight }, index) => ({
        name,
        weight,
        value,
        exactFrequencies: held[1][index]![0],
        identifierFrequencies: held[1][index]![1],
      }));
    }
    const analyzed = fields.map(({ name, value, weight }) =>
      analyzeLexicalV2Field(name, value, weight)!,
    );
    this.current.set(key, [
      projectionHash,
      analyzed.map((field): Analysis => [field.exactFrequencies, field.identifierFrequencies]),
    ]);
    this.changed = true;
    this.statistics.analyzedFields += analyzed.length;
    return analyzed;
  }

  snapshot(): LexicalV2FieldAnalysisProjection | null {
    if (!this.changed && this.current.size === this.previous.size) return null;
    return { header: { build: BUILD }, entries: [...this.current] };
  }
}

function declaredKey(projectionKey: string): string {
  return `declared:${projectionKey}`;
}
