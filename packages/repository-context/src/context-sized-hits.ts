import { MAX_CONTEXT_SOURCE_BYTES } from "@lervo/context";
import type { KnowledgeQueryHit } from "@lervo/repository-knowledge";

/**
 * The hits context preparation can read whole. A query recommends a document of any size the
 * scan holds (ADR-0906); one over the context source bound is named by path and never excerpted,
 * so callers that prepare text take the next hits instead.
 */
export function contextSizedHits(hits: readonly KnowledgeQueryHit[]): KnowledgeQueryHit[] {
  return hits.filter((hit) => hit.byteCount <= MAX_CONTEXT_SOURCE_BYTES);
}
