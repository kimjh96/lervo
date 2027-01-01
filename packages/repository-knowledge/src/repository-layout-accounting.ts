import { inOneOrder } from "@lervo/name-order-contract";

import { stableId } from "./integrity.js";
import type { RepositoryLayoutCandidates } from "./repository-layout-candidates.js";
import { RepositoryKnowledgeError } from "./types.js";

/** Each classified candidate must survive planning in exactly one stated outcome. */
function assertRepositoryLayoutCandidateAccounting(input: {
  candidates: string[];
  outcomes: string[];
}): void {
  const candidates = new Set(input.candidates);
  const outcomes = new Set(input.outcomes);
  if (
    candidates.size !== input.candidates.length ||
    outcomes.size !== input.outcomes.length ||
    candidates.size !== outcomes.size ||
    [...candidates].some((path) => !outcomes.has(path))
  )
    throw new RepositoryKnowledgeError(
      "knowledge_reconciliation_conflict",
      "Every repository layout candidate requires exactly one outcome.",
    );
}

/**
 * Destination conflicts keep their source outcome even though no operation can execute; moves
 * held for destination capacity (ADR-0583), and moves of a document whose concept file cannot be
 * read safely, stay in place the same way.
 */
export function accountRepositoryLayoutCandidates(input: {
  classified: RepositoryLayoutCandidates;
  blockedDestinations: ReadonlySet<string>;
  heldDestinations?: ReadonlySet<string>;
  /** Source paths whose concept file the registry held. */
  heldSources?: ReadonlySet<string>;
}) {
  const { classified, blockedDestinations } = input;
  const heldDestinations = input.heldDestinations ?? new Set<string>();
  const heldSources = input.heldSources ?? new Set<string>();
  const { candidates } = classified;
  const deferralReason = (item: RepositoryLayoutCandidates["candidates"][number]) =>
    blockedDestinations.has(item.toPath)
      ? ("destination_conflict" as const)
      : heldDestinations.has(item.toPath)
        ? ("destination_capacity" as const)
        : heldSources.has(item.source.path)
          ? ("registry_unreadable" as const)
          : null;
  const executableCandidates = candidates.filter((item) => deferralReason(item) === null);
  const deferredDocuments = [
    ...classified.deferredDocuments,
    ...candidates
      .filter((item) => deferralReason(item) !== null)
      .map((item) => {
        const reason = deferralReason(item)!;
        return {
          classificationId:
            item.semanticClassification?.classificationId ??
            stableId("kdroute", [item.source.path, item.source.contentHash, item.toPath]),
          subject:
            item.classification === "decision"
              ? ("decision" as const)
              : item.classification === "instruction"
                ? ("instruction" as const)
                : ("document" as const),
          path: item.source.path,
          contentHash: item.source.contentHash,
          workspacePackage: null,
          reason,
          resolution: reason,
          basis: item.classificationBasis ?? item.reason,
          destination: item.toPath,
        };
      }),
  ].sort((a, b) => inOneOrder(a.path, b.path));
  assertRepositoryLayoutCandidateAccounting({
    candidates: [
      ...candidates.map((item) => item.source.path),
      ...classified.deferredDocuments.map((item) => item.path),
      ...classified.retainedDocuments.map((item) => item.path),
    ],
    outcomes: [
      ...executableCandidates.map((item) => item.source.path),
      ...deferredDocuments.map((item) => item.path),
      ...classified.retainedDocuments.map((item) => item.path),
    ],
  });
  return { executableCandidates, deferredDocuments };
}
