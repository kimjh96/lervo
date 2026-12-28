import {
  documentFreshnessCandidateNeedsRegeneration,
  documentFreshnessHeldStates,
  documentFreshnessProposedCandidate,
  documentFreshnessUserOwnedChange,
  freshnessEvidenceFileAllowed,
  sha256,
  type DocumentFreshnessCandidateV1,
} from "@lervo/repository-knowledge";
import type { FreshnessGenerationContext } from "./freshness-generation.js";
import { recordFreshnessRejection } from "./freshness-events.js";
import { writeFreshnessCandidate } from "./freshness-state-store.js";
import { freshnessDependenciesCurrent } from "./freshness-dependencies.js";
import { supersedeFreshnessCandidate } from "./freshness-apply.js";
import { applyVerifiedFreshness } from "./freshness-auto-apply.js";
import { retireRecordFreshnessWork } from "./freshness-record-retirement.js";
import { freshnessUserOwnedBytes } from "./freshness-user-owned-bytes.js";

/**
 * ADR-1070: whether every file the candidate stands on may be sent. One from an earlier version may
 * be about a document, or cite a file, whose name marks a possible secret, and its review would
 * send those bytes again. A cited path that no longer exists has none.
 */
function judgedOnSentFiles({
  documentPath,
  dependencyWitness: witness,
}: DocumentFreshnessCandidateV1): boolean {
  const gone = new Set(
    witness?.objects.filter((object) => object.objectName === null).map((object) => object.path),
  );
  return (
    freshnessEvidenceFileAllowed(documentPath) &&
    (witness?.evidence ?? []).every(
      ({ path }) => gone.has(path) || freshnessEvidenceFileAllowed(path),
    )
  );
}

/**
 * Technical invalidation preserves old evidence and never creates approval or an owner hold. A
 * candidate Lervo cannot finish under ADR-0561, such as a record that waited for owner authority,
 * is superseded as `candidate_invalid` so its finding regenerates under the current rules. A
 * record's candidate is retired first (ADR-0716).
 */
export async function recoverFreshnessCandidates(
  context: FreshnessGenerationContext,
  candidates: DocumentFreshnessCandidateV1[],
): Promise<DocumentFreshnessCandidateV1[]> {
  const result = [];
  // A suggestion an earlier version left in a store view is reopened: its bytes are proposed there.
  const { userOwnedBytes } = await freshnessUserOwnedBytes(context.storage.paths.repositoryRoot);
  for (const stored of await retireRecordFreshnessWork(context, candidates)) {
    const candidate =
      userOwnedBytes === "proposed" ? documentFreshnessProposedCandidate(stored) : stored;
    if (candidate !== stored)
      await writeFreshnessCandidate(context.storage.paths.repositoryRoot, candidate);
    if (documentFreshnessCandidateNeedsRegeneration(candidate)) {
      const next: DocumentFreshnessCandidateV1 = {
        ...candidate,
        state: "superseded",
        rejection: {
          reasonCode: "candidate_invalid",
          rejectorKind: "deterministic",
          contestedHunkIds: [],
        },
        updatedAt: context.now().toISOString(),
      };
      await writeFreshnessCandidate(context.storage.paths.repositoryRoot, next);
      recordFreshnessRejection({
        storage: context.storage,
        candidate: next,
        occurredAt: next.updatedAt,
      });
      result.push(next);
    } else if (
      [
        "generated",
        "verified",
        "waiting_authority",
        "verified_pending_cross_check",
        "suggested",
        "partially_applied",
      ].includes(candidate.state) &&
      (!judgedOnSentFiles(candidate) ||
        (candidate.dependencyWitness !== undefined &&
          !(await freshnessDependenciesCurrent(
            context.storage.paths.repositoryRoot,
            candidate.dependencyWitness,
          ))))
    ) {
      result.push(
        await supersedeFreshnessCandidate({
          storage: context.storage,
          candidate,
          now: context.now(),
        }),
      );
    } else if (
      (candidate.state === "verified" || candidate.state === "verified_pending_cross_check") &&
      documentFreshnessUserOwnedChange(candidate)
    ) {
      // AGENTS.md invariant 5: a stored candidate that writes user-owned bytes is a suggestion.
      const suggested: DocumentFreshnessCandidateV1 = {
        ...candidate,
        state: "suggested",
        updatedAt: context.now().toISOString(),
      };
      await writeFreshnessCandidate(context.storage.paths.repositoryRoot, suggested);
      result.push(suggested);
    } else result.push(candidate);
  }
  return result;
}

/**
 * Supersedes open candidates whose document bytes moved under them (F5): an owner edit during
 * review always wins, and the next observation produces a fresh candidate from the new bytes.
 */
export async function supersedeMovedCandidates(
  context: FreshnessGenerationContext,
  candidates: DocumentFreshnessCandidateV1[],
): Promise<DocumentFreshnessCandidateV1[]> {
  const root = context.storage.paths.repositoryRoot;
  const result: DocumentFreshnessCandidateV1[] = [];
  for (const candidate of candidates) {
    if (
      (!documentFreshnessHeldStates.has(candidate.state) && candidate.state !== "generated") ||
      candidate.operation === "archive"
    ) {
      result.push(candidate);
      continue;
    }
    const bytes = await workingBytes(root, candidate.documentPath);
    const expected = candidate.appliedHash ?? candidate.sourceHash;
    result.push(
      bytes !== null && sha256(bytes) === expected
        ? candidate
        : await supersedeFreshnessCandidate({
            storage: context.storage,
            candidate,
            now: context.now(),
          }),
    );
  }
  return result;
}

/** A crash between verification and apply leaves `verified` candidates; Lervo finishes them. */
export async function resumeVerifiedCandidates(
  context: FreshnessGenerationContext,
  candidates: readonly DocumentFreshnessCandidateV1[],
): Promise<void> {
  for (const candidate of candidates) {
    if (candidate.state !== "verified" || candidate.operation === "no_change_needed") continue;
    try {
      await applyVerifiedFreshness(context, candidate);
    } catch (error) {
      if (!(error instanceof DocumentFreshnessOperationError)) throw error;
    }
  }
}

import { workingBytes } from "./freshness-cycle-observation.js";
import { DocumentFreshnessOperationError } from "./freshness-document-io.js";
