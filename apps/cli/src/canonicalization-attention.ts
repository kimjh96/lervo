// The operating attention item for one canonicalization candidate the background reviewer still owns.
import type { CanonicalizationAttentionItemV1 } from "@lervo/application-contract";
import {
  canonicalizationCandidateHeld,
  type CanonicalizationCandidateInspection,
} from "@lervo/repository-knowledge";

export function canonicalizationItem(
  candidate: CanonicalizationCandidateInspection,
): CanonicalizationAttentionItemV1 | null {
  if (
    candidate.observedState !== "candidate" &&
    candidate.observedState !== "pending" &&
    candidate.observedState !== "stale"
  ) {
    return null;
  }
  return {
    schemaVersion: 1,
    kind: "canonicalization_review",
    itemId: candidate.candidateId,
    state:
      candidate.observedState !== "stale" && canonicalizationCandidateHeld(candidate)
        ? "lervo_debt"
        : candidate.observedState,
    candidateId: candidate.candidateId,
    candidateHash: candidate.contentHash,
    sourcePaths: candidate.sourceBindings.map((binding) => binding.path).sort(),
    responsibilities: [
      ...new Set(candidate.sourceBindings.map((binding) => binding.responsibility)),
    ].sort(),
    recommendedRoots: [...candidate.recommendedRoots].sort(),
    outcomeKind: candidate.outcome?.kind ?? null,
    proposedTargetPaths:
      candidate.outcome?.kind === "canonical_update"
        ? candidate.outcome.targets.map((target) => target.path).sort()
        : candidate.outcome?.kind === "review_draft"
          ? candidate.outcome.drafts.map((draft) => draft.targetPath).sort()
          : [],
    hasProposedContent: candidate.outcome?.kind === "review_draft",
    createdAt: candidate.createdAt,
    // ADR-0561: the background canonical reviewer resolves every candidate; none waits for the owner.
    actionOwner: "reviewer",
    requiresUserAction: false,
    blocking: false,
    instruction:
      candidate.observedState === "stale"
        ? `The background canonical reviewer closes stale candidate ${candidate.candidateId}, because its source bindings changed.`
        : canonicalizationCandidateHeld(candidate)
          ? `Lervo debt: the background canonical reviewer deferred candidate ${candidate.candidateId} twice, so it stays held until its sources change. Inspect it with lervo knowledge canonicalization status ${candidate.candidateId} --json.`
          : `The background canonical reviewer promotes or rejects candidate ${candidate.candidateId} after its independent review. Inspect it with lervo knowledge canonicalization status ${candidate.candidateId} --json.`,
  };
}
