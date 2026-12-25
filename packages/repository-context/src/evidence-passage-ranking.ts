import type { EvidencePassage } from "@lervo/context";
import { searchableText } from "@lervo/repository-knowledge";
import {
  SEARCH_MAX_RESULTS,
  SEARCH_MAX_SOURCE_CHARACTERS,
  searchSourcesWithinCorpus,
  type SearchSourceInput,
} from "@lervo/search";
import { LexicalV2SearchIndex } from "@lervo/search-adapter-lexical-v2";

import { searchTitle } from "./search-source-parts.js";

/** A document of a query's recommendations, split into its passages. */
export interface PassageDocument {
  sourceId: string;
  path: string;
  contentHash: string;
  passages: readonly EvidencePassage[];
}

export interface RankedPassage {
  document: PassageDocument;
  passage: EvidencePassage;
}

/** The passages found, the best one first, and the documents one search had no room to rank. */
export interface PassageRanking {
  ranked: RankedPassage[];
  notRanked: PassageDocument[];
}

/**
 * The passages of the recommended documents that answer the query best, the best one first. The
 * product's search engine ranks them as it ranks documents, each passage as its own source under
 * its headings, so what ranks a passage is its own words and not where its document ranked.
 */
export function rankEvidencePassages(
  queries: readonly string[],
  documents: readonly PassageDocument[],
): PassageRanking {
  const passageOf = new Map<string, RankedPassage>();
  const groups = documents.map((document) => ({
    document,
    sources: document.passages.flatMap((passage): SearchSourceInput[] => {
      if (passage.text.length > SEARCH_MAX_SOURCE_CHARACTERS) return [];
      const sourceId = `${document.sourceId}:${passage.byteStart}-${passage.byteEnd}`;
      passageOf.set(sourceId, { document, passage });
      return [
        {
          kind: "verified_knowledge",
          sourceId,
          contentHash: passage.sectionHash,
          path: document.path,
          title: searchTitle([...passage.headings].join(" › ") || document.path),
          labels: [],
          text: searchableText(passage.text),
        },
      ];
    }),
  }));
  const { held, leftOut } = searchSourcesWithinCorpus(groups);
  const index = new LexicalV2SearchIndex(held.flatMap(({ sources }) => sources));
  const found = new Set(
    queries.flatMap((query) =>
      index.search(query, SEARCH_MAX_RESULTS).hits.map(({ source }) => source.sourceId),
    ),
  );
  return {
    ranked: [...found].map((sourceId) => passageOf.get(sourceId)!),
    notRanked: leftOut.map(({ document }) => document),
  };
}
