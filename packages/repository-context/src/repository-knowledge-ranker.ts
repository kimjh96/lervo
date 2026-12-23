import type { RepositoryKnowledgeQueryRanker } from "@lervo/repository-knowledge";
import {
  LEXICAL_V2_ADAPTER_BUILD_ID,
  LEXICAL_V2_SEARCH_ENGINE,
  LexicalV2SearchIndex,
  LexicalV2FieldAnalysisCache,
} from "@lervo/search-adapter-lexical-v2";
import { SEARCH_MAX_RESULTS, searchSourcesWithinCorpus } from "@lervo/search";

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
      sources: searchSourceParts(entry),
    }));
    // Documents one source holds go first, so a few long ones cannot take the room of many.
    const { held, leftOut } = searchSourcesWithinCorpus([
      ...documents.filter(({ sources }) => sources.length === 1),
      ...documents.filter(({ sources }) => sources.length > 1),
    ]);
    const sources = held.flatMap((document) => document.sources);
    const conceptOf = new Map(
      held.flatMap(({ conceptId, sources: parts }) =>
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
      leftOut: leftOut.map(({ conceptId }) => conceptId),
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
        return index
          .search(input.query, Math.min(SEARCH_MAX_RESULTS, input.limit), {
            documentOf: conceptOf,
            ...(excludeSourceIds === undefined ? {} : { excludeSourceIds }),
          })
          .hits.map(({ source, score }) => ({ conceptId: conceptOf.get(source.sourceId)!, score }));
      },
    };
  },
};
