import {
  canonicalHash,
  contentId,
  identifySearchQuery,
  normalizeSearchText,
  prepareSearchCorpus,
  searchSourceKey,
  searchTerms,
  SEARCH_MAX_RESULTS,
  SearchError,
  type SearchEvaluationEnginePort,
  type SearchEvaluationIndexPort,
  type SearchHit,
  type SearchResponse,
  type SearchSourceInput,
} from "@lervo/search";

import {
  analyzeLexicalV2Field,
  lexicalV2IdentifierTerms,
  lexicalV2Trigrams,
  normalizeLexicalV2Field,
  type LexicalV2IndexedField,
} from "./features.js";
import type { LexicalV2FieldAnalysisCache } from "./field-analysis-cache.js";
import { LexicalV2TermPostings, type LexicalV2FrequencyProjection } from "./term-postings.js";
import { vocabularyGrams, type VocabularyGrams } from "./vocabulary-grams.js";
export const LEXICAL_V2_SEARCH_ENGINE = { id: "lexical", version: 2 } as const;
const LEXICAL_V2_ADAPTER_IMPLEMENTATION_REVISION = 6;
const RRF_RANK_CONSTANT = 60;
const RRF_SCORE_SCALE = 1_000_000;
const RRF_WINDOW = 100;
const MINIMUM_FUZZY_SIMILARITY_BASIS_POINTS = 6_000;
const MAXIMUM_FUZZY_ALIASES_PER_TERM = 8;

export const LEXICAL_V2_ADAPTER_BUILD_ID = contentId("sebuild", {
  package: "@lervo/search-adapter-lexical-v2",
  implementationRevision: LEXICAL_V2_ADAPTER_IMPLEMENTATION_REVISION,
  engine: LEXICAL_V2_SEARCH_ENGINE,
  scoring: "bm25f-identifier-component-trigram-rrf-v3",
});

interface IndexedSource {
  input: SearchSourceInput;
  fields: LexicalV2IndexedField[];
  length: number;
}

interface RankedSource {
  sourceIndex: number;
  score: number;
}

interface WeightedBranch {
  ranks: RankedSource[];
  weight: number;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function weightedFrequency(
  source: IndexedSource,
  term: string,
  projection: LexicalV2FrequencyProjection,
): number {
  return source.fields.reduce(
    (sum, item) => sum + (item[projection].get(term) ?? 0) * item.weight,
    0,
  );
}

function inverseDocumentFrequency(total: number, matching: number): number {
  return Math.max(1, Math.floor(((total + 1) * 1_000_000) / (matching + 1)));
}

function resultSetHash(hits: readonly SearchHit[]): string {
  return canonicalHash(
    hits.map((hit) => ({
      sourceKind: hit.source.kind,
      sourceId: hit.source.sourceId,
      contentHash: hit.source.contentHash,
      rank: hit.rank,
      score: hit.score,
    })),
  );
}

export class LexicalV2SearchIndex implements SearchEvaluationIndexPort {
  readonly engine = LEXICAL_V2_SEARCH_ENGINE;
  readonly indexId: string;
  readonly corpusDigest: string;
  private readonly sources: IndexedSource[];
  private readonly averageLength: number;
  private readonly vocabulary: ReadonlySet<string>;
  private vocabularyGrams: VocabularyGrams | undefined;
  private readonly normalizedFields = new Map<LexicalV2IndexedField, string>();

  constructor(
    inputs: readonly SearchSourceInput[],
    options: { fieldCache?: LexicalV2FieldAnalysisCache } = {},
  ) {
    const analyze = options.fieldCache?.analyze.bind(options.fieldCache) ?? analyzeLexicalV2Field;
    const corpus = prepareSearchCorpus(inputs);
    const vocabulary = new Set<string>();
    this.sources = corpus.sources.map((input) => {
      const fields = [
        analyze("title", input.title ?? "", 12),
        analyze("path", input.path ?? "", 8),
        ...input.labels.map((label) => analyze("label", label, 10)),
        analyze("text", input.text, 2),
      ].filter((item): item is LexicalV2IndexedField => item !== null);
      let length = 0;
      for (const item of fields) {
        for (const [term, count] of item.exactFrequencies) {
          if (item.name !== "text") vocabulary.add(term);
          length += count;
        }
      }
      return { input, fields, length };
    });
    this.averageLength = Math.max(
      1,
      Math.floor(
        this.sources.reduce((sum, source) => sum + source.length, 0) /
          Math.max(1, this.sources.length),
      ),
    );
    this.vocabulary = vocabulary;
    this.corpusDigest = corpus.corpusDigest;
    this.indexId = contentId("sidx", {
      engine: LEXICAL_V2_SEARCH_ENGINE,
      corpusDigest: corpus.corpusDigest,
      scoring: "bm25f-identifier-component-trigram-rrf-v3",
    });
  }

  private rankTerms(
    postingsOf: LexicalV2TermPostings,
    terms: readonly string[],
    projection: LexicalV2FrequencyProjection,
  ): RankedSource[] {
    if (terms.length === 0) return [];
    const scores = new Map<number, number>();
    for (const term of terms) {
      const postings = postingsOf.get(term, projection);
      const documentFrequency = postings.size;
      for (const [sourceIndex, frequency] of postings) {
        const source = this.sources[sourceIndex]!;
        const lengthNormalization = 8 + Math.floor((4 * source.length) / this.averageLength);
        const saturation = Math.floor((frequency * 2_000) / (frequency + lengthNormalization));
        const contribution = Math.floor(
          (inverseDocumentFrequency(this.sources.length, documentFrequency) * saturation) / 1_000,
        );
        scores.set(sourceIndex, (scores.get(sourceIndex) ?? 0) + contribution);
      }
    }
    return [...scores]
      .map(([sourceIndex, score]) => ({ sourceIndex, score }))
      .sort(
        (left, right) =>
          right.score - left.score ||
          compareText(
            searchSourceKey(this.sources[left.sourceIndex]!.input),
            searchSourceKey(this.sources[right.sourceIndex]!.input),
          ),
      )
      .slice(0, RRF_WINDOW);
  }

  private rankLegacy(
    postingsOf: LexicalV2TermPostings,
    terms: readonly string[],
    phrase: string,
  ): RankedSource[] {
    const candidates = new Set<number>();
    for (const term of terms) {
      for (const sourceIndex of postingsOf.get(term, "exactFrequencies").keys()) {
        candidates.add(sourceIndex);
      }
    }
    return [...candidates]
      .map((sourceIndex) => {
        const source = this.sources[sourceIndex]!;
        const score = source.fields.reduce((sourceScore, item) => {
          const normalized = this.normalized(item);
          let fieldScore = normalized.includes(phrase) ? item.weight * 2 : 0;
          for (const term of terms) {
            const exactCount = item.exactFrequencies.get(term) ?? 0;
            if (exactCount > 0) fieldScore += item.weight * exactCount;
            else if (normalized.includes(term)) {
              fieldScore += Math.max(1, Math.floor(item.weight / 2));
            }
          }
          return sourceScore + fieldScore;
        }, 0);
        return { sourceIndex, score };
      })
      .filter((item) => item.score > 0)
      .sort(
        (left, right) =>
          right.score - left.score ||
          compareText(
            searchSourceKey(this.sources[left.sourceIndex]!.input),
            searchSourceKey(this.sources[right.sourceIndex]!.input),
          ),
      )
      .slice(0, RRF_WINDOW);
  }

  /** A candidate field's normalized text, kept once computed; a search reads only candidates. */
  private normalized(field: LexicalV2IndexedField): string {
    const known = this.normalizedFields.get(field);
    if (known !== undefined) return known;
    const normalized = normalizeLexicalV2Field(field.value);
    this.normalizedFields.set(field, normalized);
    return normalized;
  }

  private fuzzyAliases(queryTerms: readonly string[]): Map<string, number> {
    const aliases = new Map<string, number>();
    if (queryTerms.length === 0) return aliases;
    this.vocabularyGrams ??= vocabularyGrams(this.vocabulary);
    const grams = this.vocabularyGrams;
    for (const queryTerm of queryTerms) {
      const queryGrams = lexicalV2Trigrams(queryTerm);
      if (queryGrams.length === 0) continue;
      const overlaps = new Map<string, number>();
      for (const gram of queryGrams) {
        for (const term of grams.terms.get(gram) ?? []) {
          overlaps.set(term, (overlaps.get(term) ?? 0) + 1);
        }
      }
      const ranked = [...overlaps]
        .map(([term, overlap]) => ({
          term,
          similarity: Math.floor(
            (2 * overlap * 10_000) / (queryGrams.length + grams.gramCounts.get(term)!),
          ),
        }))
        .filter(
          (item) =>
            item.similarity >= MINIMUM_FUZZY_SIMILARITY_BASIS_POINTS && item.term !== queryTerm,
        )
        .sort(
          (left, right) => right.similarity - left.similarity || compareText(left.term, right.term),
        )
        .slice(0, MAXIMUM_FUZZY_ALIASES_PER_TERM);
      for (const item of ranked) {
        aliases.set(item.term, Math.max(aliases.get(item.term) ?? 0, item.similarity));
      }
    }
    return aliases;
  }

  private rankFuzzy(
    postingsOf: LexicalV2TermPostings,
    aliases: ReadonlyMap<string, number>,
  ): RankedSource[] {
    if (aliases.size === 0) return [];
    const terms = [...aliases.keys()];
    return this.rankTerms(postingsOf, terms, "exactFrequencies").map((item) => ({
      ...item,
      score: Math.max(
        1,
        Math.floor(
          (item.score *
            Math.max(
              ...terms.map((term) =>
                weightedFrequency(this.sources[item.sourceIndex]!, term, "exactFrequencies") > 0
                  ? aliases.get(term)!
                  : 0,
              ),
            )) /
            10_000,
        ),
      ),
    }));
  }

  /**
   * `excludeSourceIds` drops sources before the limit applies, so a caller that withholds some
   * sources, such as historical documents, still gets a full page of the rest.
   */
  search(
    query: string,
    limit = 10,
    options: { excludeSourceIds?: ReadonlySet<string> } = {},
  ): SearchResponse {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > SEARCH_MAX_RESULTS) {
      throw new SearchError(
        "invalid_query",
        `The search result limit must be between 1 and ${SEARCH_MAX_RESULTS}.`,
      );
    }
    const exactTerms = [...new Set(searchTerms(query, "invalid_query"))];
    const exactTermSet = new Set(exactTerms);
    const postings = new LexicalV2TermPostings(this.sources);
    const unmatchedTerms = exactTerms.filter(
      (term) => postings.get(term, "exactFrequencies").size === 0,
    );
    const expandedTerms = [
      ...new Set([...unmatchedTerms, ...lexicalV2IdentifierTerms(query, exactTermSet)]),
    ].filter((term) => [...term].length > 1);
    const aliases = this.fuzzyAliases(unmatchedTerms);
    const branches: WeightedBranch[] = [
      { ranks: this.rankLegacy(postings, exactTerms, normalizeSearchText(query)), weight: 3 },
      { ranks: this.rankTerms(postings, exactTerms, "exactFrequencies"), weight: 1 },
      { ranks: this.rankTerms(postings, expandedTerms, "exactFrequencies"), weight: 1 },
      { ranks: this.rankTerms(postings, expandedTerms, "identifierFrequencies"), weight: 1 },
      { ranks: this.rankFuzzy(postings, aliases), weight: 1 },
    ].filter((branch) => branch.ranks.length > 0);
    const fused = new Map<number, number>();
    for (const branch of branches) {
      branch.ranks.forEach((item, index) => {
        const contribution = Math.floor(
          (branch.weight * RRF_SCORE_SCALE) / (RRF_RANK_CONSTANT + index + 1),
        );
        fused.set(item.sourceIndex, (fused.get(item.sourceIndex) ?? 0) + contribution);
      });
    }
    const excluded = options.excludeSourceIds;
    const scored = [...fused]
      .filter(
        ([sourceIndex]) =>
          excluded === undefined || !excluded.has(this.sources[sourceIndex]!.input.sourceId),
      )
      .map(([sourceIndex, score]) => ({ sourceIndex, score }))
      .sort(
        (left, right) =>
          right.score - left.score ||
          compareText(
            searchSourceKey(this.sources[left.sourceIndex]!.input),
            searchSourceKey(this.sources[right.sourceIndex]!.input),
          ),
      )
      .slice(0, limit);
    const matchedTerms = [...aliases.keys(), ...exactTerms, ...expandedTerms];
    const hits: SearchHit[] = scored.map((item, index) => {
      const source = this.sources[item.sourceIndex]!;
      const matchedFields = [
        ...new Set(
          source.fields
            .filter((candidate) =>
              matchedTerms.some(
                (term) =>
                  candidate.exactFrequencies.has(term) || candidate.identifierFrequencies.has(term),
              ),
            )
            .map((candidate) => candidate.name),
        ),
      ].sort() as SearchHit["matchedFields"];
      return {
        source: {
          kind: source.input.kind,
          sourceId: source.input.sourceId,
          contentHash: source.input.contentHash,
          ...(source.input.path === undefined ? {} : { path: source.input.path }),
        },
        rank: index + 1,
        score: item.score,
        matchedFields,
      };
    });
    return {
      schemaVersion: 1,
      engine: LEXICAL_V2_SEARCH_ENGINE,
      indexId: this.indexId,
      ...identifySearchQuery(query),
      requestedLimit: limit,
      hits,
      resultSetHash: resultSetHash(hits),
    };
  }
}

export const lexicalV2SearchEvaluationEngine: SearchEvaluationEnginePort = {
  engine: LEXICAL_V2_SEARCH_ENGINE,
  adapterBuildId: LEXICAL_V2_ADAPTER_BUILD_ID,
  buildIndex: (sources) => new LexicalV2SearchIndex(sources),
};
