import { MAX_CONTEXT_SOURCE_BYTES } from "@lervo/context";
import type { KnowledgeQueryHit } from "@lervo/repository-knowledge";

import { contextSizedHits } from "./context-sized-hits.js";
import type { QualityCandidate, QualityPassage } from "./repository-quality-evidence.js";

/** A recommended document left without exact text, and why. Sizes are given where one decided. */
export type EvidenceOmission = { path: string } & (
  | {
      reason: "evidence_source_too_large" | "evidence_over_budget";
      bytes: number;
      maximumBytes: number;
    }
  | {
      reason:
        | "evidence_rank_limit"
        | "evidence_not_ranked"
        | "evidence_instruction_source"
        | "evidence_observation_bound"
        | "evidence_not_prepared";
    }
);

/**
 * The recommended documents a preparation takes passages from: every one within the context source
 * bound. A larger one is never excerpted (ADR-0906); it is named.
 */
export function selectEvidenceCandidates(hits: readonly KnowledgeQueryHit[]): {
  candidates: KnowledgeQueryHit[];
  omitted: EvidenceOmission[];
} {
  const candidates = contextSizedHits(hits);
  const read = new Set(candidates);
  return {
    candidates,
    omitted: hits
      .filter((hit) => !read.has(hit))
      .map(({ path, byteCount }) => ({
        path,
        reason: "evidence_source_too_large",
        bytes: byteCount,
        maximumBytes: MAX_CONTEXT_SOURCE_BYTES,
      })),
  };
}

/** The exact text a preparation delivers: none, with every candidate named, when it has no plan. */
export function deliveredEvidence(
  prepared: { passages: QualityPassage[]; omittedPassages: EvidenceOmission[] } | null,
  candidates: readonly QualityCandidate[],
): { passages: QualityPassage[]; omittedPassages: EvidenceOmission[] } {
  return prepared === null
    ? {
        passages: [],
        omittedPassages: candidates.map(({ path }) => ({ path, reason: "evidence_not_prepared" })),
      }
    : { passages: prepared.passages, omittedPassages: prepared.omittedPassages };
}
