import type { RepositoryKnowledgeQueryRanker } from "@lervo/repository-knowledge";
import {
  LEXICAL_V2_ADAPTER_BUILD_ID,
  LEXICAL_V2_SEARCH_ENGINE,
  LexicalV2SearchIndex,
  LexicalV2FieldAnalysisCache,
} from "@lervo/search-adapter-lexical-v2";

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
    const index = new LexicalV2SearchIndex(
      entries.map((entry) => ({
        kind: "verified_knowledge" as const,
        sourceId: entry.conceptId,
        contentHash: entry.contentHash,
        path: entry.path,
        title: entry.title,
        labels: entry.labels,
        text: entry.text,
        ...(entry.projectionKey === undefined ? {} : { projectionKey: entry.projectionKey }),
      })),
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
        return index
          .search(
            input.query,
            input.limit,
            input.exclude === undefined ? {} : { excludeSourceIds: input.exclude },
          )
          .hits.map((hit) => ({
            conceptId: hit.source.sourceId,
            score: hit.score,
          }));
      },
    };
  },
};
