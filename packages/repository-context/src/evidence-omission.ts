import { MAX_CONTEXT_SOURCE_BYTES, type EvidenceSelectionOmission } from "@lervo/context";
import type { KnowledgeQueryHit } from "@lervo/repository-knowledge";

import type { QualityCandidate, QualityPassage } from "./repository-quality-evidence.js";

/** How many recommended documents, from the first, a preparation reads for exact text. */
const EVIDENCE_CANDIDATE_LIMIT = 5;

/** A recommended document left without exact text, and why. Sizes are given where one decided. */
export type EvidenceOmission = { path: string } & (
  | EvidenceSelectionOmission
  | { reason: "evidence_source_too_large"; bytes: number; maximumBytes: number }
  | {
      reason:
        | "evidence_rank_limit"
        | "evidence_instruction_source"
        | "evidence_observation_bound"
        | "evidence_not_prepared";
    }
);

/**
 * The recommended documents a preparation reads for exact text. One over the context source bound
 * is never excerpted (ADR-0906), so the next one takes its place; every other hit is named.
 */
export function selectEvidenceCandidates(hits: readonly KnowledgeQueryHit[]): {
  candidates: KnowledgeQueryHit[];
  omitted: EvidenceOmission[];
} {
  const candidates: KnowledgeQueryHit[] = [];
  const omitted: EvidenceOmission[] = [];
  for (const hit of hits)
    if (hit.byteCount > MAX_CONTEXT_SOURCE_BYTES)
      omitted.push({
        path: hit.path,
        reason: "evidence_source_too_large",
        bytes: hit.byteCount,
        maximumBytes: MAX_CONTEXT_SOURCE_BYTES,
      });
    else if (candidates.length >= EVIDENCE_CANDIDATE_LIMIT)
      omitted.push({ path: hit.path, reason: "evidence_rank_limit" });
    else candidates.push(hit);
  return { candidates, omitted };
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
