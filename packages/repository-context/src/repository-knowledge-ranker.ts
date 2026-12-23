import type { RepositoryKnowledgeQueryRanker } from "@lervo/repository-knowledge";
import {
  LEXICAL_V2_ADAPTER_BUILD_ID,
  LEXICAL_V2_SEARCH_ENGINE,
  LexicalV2SearchIndex,
  LexicalV2FieldAnalysisCache,
} from "@lervo/search-adapter-lexical-v2";
import { SEARCH_MAX_RESULTS } from "@lervo/search";

import { searchSourceParts } from "./search-source-parts.js";

export const productDefaultRepositoryKnowledgeRanker: RepositoryKnowledgeQueryRanker = {
  prepare(entries, reuse) {
    const previous = reuse?.previousProjection;
    const header = previous?.header as { adapterBuildId?: unknown; fields?: unknown } | undefined;
    const fields =
      reuse === undefined
        ? undefined
        : new LexicalV2FieldAnalysisCache(
            header?.adapterBuildId === LEXICAL_V2_ADAPTER_BUILD_ID
              ? { header: header.fields, entries: previous?.entries }
              : null,
          );
    const documents = entries.map((entry) => ({
      conceptId: entry.conceptId,
      parts: searchSourceParts(entry),
    }));
    const sources = documents.flatMap((document) => document.parts);
    const conceptOf = new Map(
      documents.flatMap(({ conceptId, parts }) =>
        parts.map((part) => [part.sourceId, conceptId] as const),
      ),
    );
    const index = new LexicalV2SearchIndex(
      sources,
      fields === undefined ? {} : { fieldCache: fields },
    );
    const projection = fields?.snapshot();
    return {
      engine: LEXICAL_V2_SEARCH_ENGINE,
      adapterBuildId: LEXICAL_V2_ADAPTER_BUILD_ID,
      ...(projection == null
        ? {}
        : {
            preparationProjection: {
              header: { adapterBuildId: LEXICAL_V2_ADAPTER_BUILD_ID, fields: projection.header },
              entries: projection.entries,
            },
          }),
      rank(input) {
        const { exclude } = input;
        const excludeSourceIds =
          exclude === undefined
            ? undefined
            : new Set(
                sources
                  .map((source) => source.sourceId)
                  .filter((sourceId) => exclude.has(conceptOf.get(sourceId)!)),
              );
        // Parts of one document may fill several places, so the page asks for that many more.
        const limit = Math.min(SEARCH_MAX_RESULTS, input.limit + sources.length - entries.length);
        const best = new Map<string, number>();
        for (const hit of index.search(
          input.query,
          limit,
          excludeSourceIds === undefined ? {} : { excludeSourceIds },
        ).hits) {
          const conceptId = conceptOf.get(hit.source.sourceId)!;
          // Hits come best first: a document stands where its best part does.
          if (!best.has(conceptId)) best.set(conceptId, hit.score);
        }
        return [...best].slice(0, input.limit).map(([conceptId, score]) => ({ conceptId, score }));
      },
    };
  },
};
