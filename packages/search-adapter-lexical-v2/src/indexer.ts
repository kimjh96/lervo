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

import { LexicalV2CorpusPostings, type LexicalV2TermKind } from "./corpus-postings.js";
import {
  lexicalV2IdentifierTerms,
  lexicalV2SourceFields,
  normalizeLexicalV2Field,
  type LexicalV2FieldName,
} from "./features.js";
import { LexicalV2IndexSegments } from "./index-segments.js";
import {
  RankFusion,
  type LexicalV2SearchScope,
  type RankedSource,
  type WeightedBranch,
} from "./rank-fusion.js";
import {
  insideWordFrequency,
  inverseDocumentFrequency,
  lengthNormalization,
  phraseFrequency,
  termContribution,
} from "./term-scoring.js";
import {
  fuzzyAliases,
  SIMILARITY_BASIS_POINTS,
  vocabularyGrams,
  type VocabularyGrams,
} from "./vocabulary-grams.js";

export const LEXICAL_V2_SEARCH_ENGINE = { id: "lexical", version: 2 } as const;
const LEXICAL_V2_ADAPTER_IMPLEMENTATION_REVISION = 7;
// v4: the phrase branch weighs terms by rarity and document length (ADR-0852 §8).
const LEXICAL_V2_SCORING = "bm25f-identifier-component-trigram-rrf-v4";
/** How much each branch counts when the branches are joined. */
const BRANCH_WEIGHTS = { phrase: 3, exact: 1, expanded: 1, identifiers: 1, fuzzy: 1 } as const;

export const LEXICAL_V2_ADAPTER_BUILD_ID = contentId("sebuild", {
  package: "@lervo/search-adapter-lexical-v2",
  implementationRevision: LEXICAL_V2_ADAPTER_IMPLEMENTATION_REVISION,
  engine: LEXICAL_V2_SEARCH_ENGINE,
  scoring: LEXICAL_V2_SCORING,
});

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

interface PhraseCandidate {
  /** Each query term's weighted count in the source, whole or inside longer words. */
  frequencies: Map<string, number>;
  phraseFrequency: number;
}

function addFrequency({ frequencies }: PhraseCandidate, term: string, frequency: number): void {
  frequencies.set(term, (frequencies.get(term) ?? 0) + frequency);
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
  private readonly sources: readonly SearchSourceInput[];
  private readonly identities: readonly { sourceId: string; key: string }[];
  private readonly averageLength: number;
  private readonly postings: LexicalV2CorpusPostings;
  private vocabularyGrams: VocabularyGrams | undefined;

  constructor(
    inputs: readonly SearchSourceInput[],
    options: { segments?: LexicalV2IndexSegments } = {},
  ) {
    const segments = options.segments ?? new LexicalV2IndexSegments();
    const corpus = prepareSearchCorpus(inputs, segments.recall);
    this.sources = corpus.sources;
    const fields = this.sources.map(lexicalV2SourceFields);
    this.postings = new LexicalV2CorpusPostings(fields, segments.place(corpus, fields));
    this.identities = this.sources.map((source) => ({
      sourceId: source.sourceId,
      key: searchSourceKey(source),
    }));
    this.averageLength = Math.max(
      1,
      Math.floor(
        this.postings.lengths.reduce((sum, length) => sum + length, 0) /
          Math.max(1, this.sources.length),
      ),
    );
    this.corpusDigest = corpus.corpusDigest;
    this.indexId = contentId("sidx", {
      engine: LEXICAL_V2_SEARCH_ENGINE,
      corpusDigest: corpus.corpusDigest,
      scoring: LEXICAL_V2_SCORING,
    });
  }

  private lengthNormalization(sourceIndex: number): number {
    return lengthNormalization(this.postings.lengths[sourceIndex]!, this.averageLength);
  }

  private rankTerms(
    terms: readonly string[],
    kind: LexicalV2TermKind,
    fusion: RankFusion,
  ): RankedSource[] {
    if (terms.length === 0) return [];
    const scores = new Map<number, number>();
    for (const term of terms) {
      const postings = this.postings.weighted(term, kind);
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
    const sorted = [...scores]
      .map(([sourceIndex, score]) => ({ sourceIndex, score }))
      .sort(
        (left, right) =>
          right.score - left.score ||
          compareText(
            this.identities[left.sourceIndex]!.key,
            this.identities[right.sourceIndex]!.key,
          ),
      );
    return fusion.window(sorted);
  }

  /**
   * The phrase branch: the whole query and each term, also inside longer words, scored with the
   * other branches' inverse document frequency and length normalization (ADR-0852 §8), so a long
   * document no longer wins by repeating common words. A term's document frequency counts every
   * candidate that holds it, whole or inside a word; the phrase is at least as rare as its rarest
   * term, so it takes that term's.
   */
  private rankPhrase(terms: readonly string[], phrase: string, fusion: RankFusion): RankedSource[] {
    const { fields, sourceOf } = this.postings;
    const candidates = new Map<number, PhraseCandidate>();
    const holdersOf = terms.map((term) => {
      const holders = new Set<number>();
      this.postings.each(term, "exact", (field, count) => {
        const sourceIndex = sourceOf[field]!;
        let candidate = candidates.get(sourceIndex);
        if (candidate === undefined) {
          candidate = { frequencies: new Map(), phraseFrequency: 0 };
          candidates.set(sourceIndex, candidate);
        }
        holders.add(field);
        addFrequency(candidate, term, fields[field]!.weight * count);
      });
      return holders;
    });
    terms.forEach((term, index) => {
      this.postings.eachInside(term, (field) => {
        const candidate = candidates.get(sourceOf[field]!);
        if (candidate === undefined || holdersOf[index]!.has(field)) return;
        holdersOf[index]!.add(field);
        addFrequency(candidate, term, insideWordFrequency(fields[field]!.weight));
      });
    });
    // Only a field that holds every term can hold the phrase, and one term is its own phrase.
    const [holders = new Set<number>(), ...others] = holdersOf;
    for (const field of holders) {
      if (!others.every((other) => other.has(field))) continue;
      const { value, weight } = fields[field]!;
      if (phrase === terms[0] || normalizeLexicalV2Field(value).includes(phrase))
        candidates.get(sourceOf[field]!)!.phraseFrequency += phraseFrequency(weight);
    }
    const holding = new Map<string, number>();
    for (const { frequencies } of candidates.values()) {
      for (const term of frequencies.keys()) holding.set(term, (holding.get(term) ?? 0) + 1);
    }
    const total = this.sources.length;
    const phraseRarity = Math.max(
      0,
      ...terms.map((term) => inverseDocumentFrequency(total, holding.get(term) ?? 0)),
    );
    const sorted = [...candidates]
      .map(([sourceIndex, { frequencies, phraseFrequency: phraseCount }]) => {
        const length = this.lengthNormalization(sourceIndex);
        let score = phraseCount > 0 ? termContribution(phraseCount, phraseRarity, length) : 0;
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
            this.identities[left.sourceIndex]!.key,
            this.identities[right.sourceIndex]!.key,
          ),
      );
    return fusion.window(sorted);
  }

  private fuzzyAliases(queryTerms: readonly string[]): Map<string, number> {
    if (queryTerms.length === 0) return new Map();
    this.vocabularyGrams ??= vocabularyGrams(this.postings.headVocabulary());
    return fuzzyAliases(this.vocabularyGrams, queryTerms);
  }

  private rankFuzzy(aliases: ReadonlyMap<string, number>, fusion: RankFusion): RankedSource[] {
    if (aliases.size === 0) return [];
    const terms = [...aliases.keys()];
    const holders = terms.map((term) => this.postings.weighted(term, "exact"));
    return this.rankTerms(terms, "exact", fusion).map((item) => ({
      ...item,
      score: Math.max(
        1,
        Math.floor(
          (item.score *
            Math.max(
              ...terms.map((term, index) =>
                holders[index]!.has(item.sourceIndex) ? aliases.get(term)! : 0,
              ),
            )) /
            SIMILARITY_BASIS_POINTS,
        ),
      ),
    }));
  }

  /** The names of the fields that hold a term or an identifier part, for each source asked for. */
  private matchedFields(
    terms: readonly string[],
    sourceIndexes: readonly number[],
  ): Map<number, Set<LexicalV2FieldName>> {
    const { fields, sourceOf } = this.postings;
    const matched = new Map(sourceIndexes.map((index) => [index, new Set<LexicalV2FieldName>()]));
    for (const term of new Set(terms)) {
      for (const kind of ["exact", "identifiers"] as const)
        this.postings.each(term, kind, (field) =>
          matched.get(sourceOf[field]!)?.add(fields[field]!.name),
        );
    }
    return matched;
  }

  /**
   * A page holds `limit` documents whenever that many in `scope` match. A document of several
   * sources takes its best place in each branch and is returned as one of them.
   */
  search(query: string, limit = 10, scope: LexicalV2SearchScope = {}): SearchResponse {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > SEARCH_MAX_RESULTS) {
      throw new SearchError(
        "invalid_query",
        `The search result limit must be between 1 and ${SEARCH_MAX_RESULTS}.`,
      );
    }
    const exactTerms = [...new Set(searchTerms(query, "invalid_query"))];
    const exactTermSet = new Set(exactTerms);
    const unmatchedTerms = exactTerms.filter(
      (term) => this.postings.weighted(term, "exact").size === 0,
    );
    const expandedTerms = [
      ...new Set([...unmatchedTerms, ...lexicalV2IdentifierTerms(query, exactTermSet)]),
    ].filter((term) => [...term].length > 1);
    const aliases = this.fuzzyAliases(unmatchedTerms);
    const fusion = new RankFusion(this.identities, scope);
    const branches: WeightedBranch[] = [
      {
        ranks: this.rankPhrase(exactTerms, normalizeSearchText(query), fusion),
        weight: BRANCH_WEIGHTS.phrase,
      },
      { ranks: this.rankTerms(exactTerms, "exact", fusion), weight: BRANCH_WEIGHTS.exact },
      { ranks: this.rankTerms(expandedTerms, "exact", fusion), weight: BRANCH_WEIGHTS.expanded },
      {
        ranks: this.rankTerms(expandedTerms, "identifiers", fusion),
        weight: BRANCH_WEIGHTS.identifiers,
      },
      { ranks: this.rankFuzzy(aliases, fusion), weight: BRANCH_WEIGHTS.fuzzy },
    ].filter((branch) => branch.ranks.length > 0);
    const scored = fusion
      .fuse(branches)
      .sort(
        (left, right) =>
          right.score - left.score ||
          compareText(
            this.identities[left.sourceIndex]!.key,
            this.identities[right.sourceIndex]!.key,
          ),
      )
      .slice(0, limit);
    const matched = this.matchedFields(
      [...aliases.keys(), ...exactTerms, ...expandedTerms],
      scored.map(({ sourceIndex }) => sourceIndex),
    );
    const hits: SearchHit[] = scored.map((item, index) => {
      const source = this.sources[item.sourceIndex]!;
      return {
        source: {
          kind: source.kind,
          sourceId: source.sourceId,
          contentHash: source.contentHash,
          ...(source.path === undefined ? {} : { path: source.path }),
        },
        rank: index + 1,
        score: item.score,
        matchedFields: [...matched.get(item.sourceIndex)!].sort(),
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
