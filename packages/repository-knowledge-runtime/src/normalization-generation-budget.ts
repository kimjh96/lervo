// How much one generation of a normalization batch may take: how many documents, and which call
// budget it spends from.
import { canonicalJson, sha256, type KnowledgeConvergenceInput } from "@lervo/repository-knowledge";

import { documentsOfFailedTurns } from "./normalization-failed-turn.js";

/**
 * A batch whose independent review timed out is regenerated with half as many documents, down to
 * one. The limit lives in the obligation's stage data, so a later baseline starts from the
 * delegated ceiling again.
 */
export function halvedNormalizationDocumentLimit(documents: number): number {
  return Math.max(1, Math.floor(documents / 2));
}

/** How many documents a batch may take: the limit the obligation learned, within `ceiling`. */
export function normalizationDocumentLimit(
  state: KnowledgeConvergenceInput,
  ceiling: number,
): number {
  const limit = state.stageData.normalizationDocumentLimit;
  return typeof limit === "number" && Number.isSafeInteger(limit) && limit >= 1
    ? Math.min(ceiling, limit)
    : ceiling;
}

/**
 * The identity of one generation's call budget. Each regeneration attempt is its own bounded
 * batch; a first generation keeps its identity. ADR-0604: so is a regeneration after a stale
 * candidate, which the apply stage bounds, so a lifecycle move never spends the calls the batch
 * had left for its review. ADR-0958: and so is a batch that comes back after a failed turn.
 */
export function normalizationGenerationBatchId(
  state: KnowledgeConvergenceInput,
  paths: readonly string[],
  attempts: readonly (readonly [string, number])[],
): string {
  const stale = state.stageData.normalizationStaleCandidateId;
  const failedTurns = documentsOfFailedTurns(state);
  const failed = paths.flatMap((path) => {
    const earlier = failedTurns.get(path);
    return earlier === undefined ? [] : [[path, earlier.attempts] as const];
  });
  return sha256(
    canonicalJson([
      state.obligationId,
      paths,
      state.snapshotHash,
      ...(attempts.length ? [attempts] : []),
      ...(typeof stale === "string" ? [{ stale }] : []),
      ...(failed.length ? [{ failed }] : []),
    ]),
  );
}
