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
  lexicalV2SourceFields,
  normalizeLexicalV2Field,
  type LexicalV2IndexedField,
} from "./features.js";
import type { LexicalV2FieldAnalysisCache } from "./field-analysis-cache.js";
import { LexicalV2TermPostings, type LexicalV2FrequencyProjection } from "./term-postings.js";
import { fuzzyAliases, vocabularyGrams, type VocabularyGrams } from "./vocabulary-grams.js";
export const LEXICAL_V2_SEARCH_ENGINE = { id: "lexical", version: 2 } as const;
const LEXICAL_V2_ADAPTER_IMPLEMENTATION_REVISION = 7;
// v4: the phrase branch weighs terms by rarity and document length (ADR-0852 §8).
const LEXICAL_V2_SCORING = "bm25f-identifier-component-trigram-rrf-v4";
const RRF_RANK_CONSTANT = 60;
const RRF_SCORE_SCALE = 1_000_000;
const RRF_WINDOW = 100;

export const LEXICAL_V2_ADAPTER_BUILD_ID = contentId("sebuild", {
  package: "@lervo/search-adapter-lexical-v2",
  implementationRevision: LEXICAL_V2_ADAPTER_IMPLEMENTATION_REVISION,
  engine: LEXICAL_V2_SEARCH_ENGINE,
  scoring: LEXICAL_V2_SCORING,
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

/** A term's share of a source's score: its rarity times its frequency saturated by length. */
function termContribution(frequency: number, rarity: number, lengthNormalization: number): number {
  const saturation = Math.floor((frequency * 2_000) / (frequency + lengthNormalization));
  return Math.floor((rarity * saturation) / 1_000);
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
  private readonly postings: LexicalV2TermPostings;
  private vocabularyGrams: VocabularyGrams | undefined;
  private readonly normalizedFields = new Map<LexicalV2IndexedField, string>();

  constructor(
    inputs: readonly SearchSourceInput[],
    options: { fieldCache?: LexicalV2FieldAnalysisCache } = {},
  ) {
    const cache = options.fieldCache;
    const corpus = prepareSearchCorpus(inputs, cache?.recall);
    const vocabulary = new Set<string>();
    this.sources = corpus.sources.map((input, sourceIndex) => {
      const fields =
        cache?.fields(input, corpus.indexSources[sourceIndex]!.searchProjectionHash) ??
        lexicalV2SourceFields(input).map(({ name, value, weight }) =>
          analyzeLexicalV2Field(name, value, weight)!,
        );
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
    this.postings = new LexicalV2TermPostings(this.sources);
    this.corpusDigest = corpus.corpusDigest;
    this.indexId = contentId("sidx", {
      engine: LEXICAL_V2_SEARCH_ENGINE,
      corpusDigest: corpus.corpusDigest,
      scoring: LEXICAL_V2_SCORING,
    });
  }

  private lengthNormalization(sourceIndex: number): number {
    return 8 + Math.floor((4 * this.sources[sourceIndex]!.length) / this.averageLength);
  }

  private rankTerms(
    terms: readonly string[],
    projection: LexicalV2FrequencyProjection,
  ): RankedSource[] {
    if (terms.length === 0) return [];
    const scores = new Map<number, number>();
    for (const term of terms) {
      const postings = this.postings.get(term, projection);
      const documentFrequency = postings.size;
      for (const [sourceIndex, frequency] of postings) {
        const contribution = termContribution(
          frequency,
          inverseDocumentFrequency(this.sources.length, documentFrequency),
          this.lengthNormalization(sourceIndex),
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

  /**
   * The phrase branch: the whole query and each term, also inside longer words, scored with the
   * other branches' inverse document frequency and length normalization (ADR-0852 §8), so a long
   * document no longer wins by repeating common words. A term's document frequency counts every
   * candidate that holds it, whole or inside a word; the phrase is at least as rare as its rarest
   * term, so it takes that term's.
   */
  private rankPhrase(terms: readonly string[], phrase: string): RankedSource[] {
    const candidates = new Set<number>();
    for (const term of terms) {
      for (const sourceIndex of this.postings.get(term, "exactFrequencies").keys()) {
        candidates.add(sourceIndex);
      }
    }
    const holding = new Map<string, number>();
    const found = [...candidates].map((sourceIndex) => {
      const frequencies = new Map<string, number>();
      let phraseFrequency = 0;
      for (const item of this.sources[sourceIndex]!.fields) {
        const normalized = this.normalized(item);
        if (normalized.includes(phrase)) phraseFrequency += item.weight * 2;
        for (const term of terms) {
          const exactCount = item.exactFrequencies.get(term) ?? 0;
          const frequency =
            exactCount > 0
              ? item.weight * exactCount
              : normalized.includes(term)
                ? Math.max(1, Math.floor(item.weight / 2))
                : 0;
          if (frequency > 0) frequencies.set(term, (frequencies.get(term) ?? 0) + frequency);
        }
      }
      for (const term of frequencies.keys()) holding.set(term, (holding.get(term) ?? 0) + 1);
      return { sourceIndex, frequencies, phraseFrequency };
    });
    const total = this.sources.length;
    const phraseRarity = Math.max(
      0,
      ...terms.map((term) => inverseDocumentFrequency(total, holding.get(term) ?? 0)),
    );
    return found
      .map(({ sourceIndex, frequencies, phraseFrequency }) => {
        const length = this.lengthNormalization(sourceIndex);
        let score =
          phraseFrequency > 0 ? termContribution(phraseFrequency, phraseRarity, length) : 0;
        for (const [term, frequency] of frequencies)
          score += termContribution(
            frequency,
            inverseDocumentFrequency(total, holding.get(term)!),
            length,
          );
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
    if (queryTerms.length === 0) return new Map();
    this.vocabularyGrams ??= vocabularyGrams(this.vocabulary);
    return fuzzyAliases(this.vocabularyGrams, queryTerms);
  }

  private rankFuzzy(aliases: ReadonlyMap<string, number>): RankedSource[] {
    if (aliases.size === 0) return [];
    const terms = [...aliases.keys()];
    return this.rankTerms(terms, "exactFrequencies").map((item) => ({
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
    const unmatchedTerms = exactTerms.filter(
      (term) => this.postings.get(term, "exactFrequencies").size === 0,
    );
    const expandedTerms = [
      ...new Set([...unmatchedTerms, ...lexicalV2IdentifierTerms(query, exactTermSet)]),
    ].filter((term) => [...term].length > 1);
    const aliases = this.fuzzyAliases(unmatchedTerms);
    const branches: WeightedBranch[] = [
      { ranks: this.rankPhrase(exactTerms, normalizeSearchText(query)), weight: 3 },
      { ranks: this.rankTerms(exactTerms, "exactFrequencies"), weight: 1 },
      { ranks: this.rankTerms(expandedTerms, "exactFrequencies"), weight: 1 },
      { ranks: this.rankTerms(expandedTerms, "identifierFrequencies"), weight: 1 },
      { ranks: this.rankFuzzy(aliases), weight: 1 },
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
