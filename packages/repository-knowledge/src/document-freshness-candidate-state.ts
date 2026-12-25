import { documentFreshnessRequiredAgreements } from "./document-freshness-classification.js";
import type {
  DocumentFreshnessCandidateState,
  DocumentFreshnessCandidateV1,
  DocumentFreshnessHunk,
} from "./document-freshness-contract.js";

/**
 * Candidate state derived from verified edit hunks and the Tier 0 outcome (ADR-0463, ADR-0557,
 * ADR-0561). Lervo needs no authority: a hunk applies once it needs no cross-check, or once the
 * candidate recorded the agreement its required number of independent checks produced.
 */

/**
 * AGENTS.md invariant 5: whether Lervo leaves the hunk to its owner. User-owned bytes are never
 * applied in a checkout; in a knowledge store view they are only proposed (ADR-0687).
 */
export function documentFreshnessHunkStaysSuggestion(
  candidate: Pick<DocumentFreshnessCandidateV1, "userOwnedBytes">,
  hunk: Pick<DocumentFreshnessHunk, "ownership">,
): boolean {
  return hunk.ownership === "user_owned" && candidate.userOwnedBytes !== "proposed";
}

function autoApplicable(
  candidate: Pick<DocumentFreshnessCandidateV1, "crossCheck" | "userOwnedBytes">,
  hunk: DocumentFreshnessHunk,
): boolean {
  if (documentFreshnessHunkStaysSuggestion(candidate, hunk)) return false;
  return !hunk.crossCheckRequired || candidate.crossCheck === "agreement";
}

/**
 * ADR-0631: a reverse header candidate only inserts header lines, so it overwrites no byte of the
 * user-owned record. Its insert-only hunks apply like Lervo-managed ones.
 */
function insertOnlyReverseHeader(
  candidate: Pick<DocumentFreshnessCandidateV1, "mechanical">,
  hunk: DocumentFreshnessHunk,
): boolean {
  return (
    candidate.mechanical?.kind === "reverse_header" &&
    hunk.range.startByte === hunk.range.endByte &&
    !hunk.crossCheckRequired
  );
}

/**
 * AGENTS.md invariant 5 under ADR-0561: whether a candidate's remaining change would write
 * user-owned bytes only. An archive of a user-owned document, or one that rewrites links in other
 * documents, counts; so does an edit whose pending hunks are all user-owned. Lervo keeps such a
 * candidate as a suggestion (`suggested`) and never applies it. An edit that mixes Lervo-managed and
 * user-owned hunks applies the managed hunks and leaves the user-owned ones as the suggestion.
 * A candidate whose user-owned bytes are proposed has no such remainder.
 */
export function documentFreshnessUserOwnedChange(
  candidate: Pick<
    DocumentFreshnessCandidateV1,
    "operation" | "hunks" | "archive" | "mechanical" | "userOwnedBytes"
  > & {
    pendingHunkIds?: readonly string[];
  },
): boolean {
  if (candidate.userOwnedBytes === "proposed") return false;
  if (candidate.operation === "archive")
    return (
      candidate.archive === null ||
      candidate.archive.ownership === "user_owned" ||
      candidate.archive.inboundLinkRewrites.length > 0
    );
  if (candidate.operation !== "edit") return false;
  const pending = candidate.pendingHunkIds === undefined ? null : new Set(candidate.pendingHunkIds);
  const remaining = candidate.hunks.filter((hunk) => pending === null || pending.has(hunk.hunkId));
  return (
    remaining.length > 0 &&
    remaining.every(
      (hunk) => hunk.ownership === "user_owned" && !insertOnlyReverseHeader(candidate, hunk),
    )
  );
}

/** Pending hunks that may apply now: no cross-check required, or the required agreement recorded. */
export function documentFreshnessAutoApplicableHunks(
  candidate: Pick<
    DocumentFreshnessCandidateV1,
    "hunks" | "crossCheck" | "pendingHunkIds" | "mechanical" | "userOwnedBytes"
  >,
): DocumentFreshnessHunk[] {
  const pending = new Set(candidate.pendingHunkIds);
  return candidate.hunks.filter(
    (hunk) =>
      pending.has(hunk.hunkId) &&
      (autoApplicable(candidate, hunk) || insertOnlyReverseHeader(candidate, hunk)),
  );
}

/**
 * The verified state for deterministically verified edit hunks under a cross-check outcome.
 * Without agreement, a hunk that requires the cross-check waits for Lervo's retried call.
 */
export function documentFreshnessVerifiedState(
  candidate: Pick<DocumentFreshnessCandidateV1, "hunks" | "crossCheck" | "userOwnedBytes">,
): DocumentFreshnessCandidateState {
  const { hunks } = candidate;
  if (hunks.some((hunk) => autoApplicable(candidate, hunk))) return "verified";
  // AGENTS.md invariant 5: only user-owned hunks remain, so the candidate is a suggestion.
  return hunks.length > 0 &&
    hunks.every((hunk) => documentFreshnessHunkStaysSuggestion(candidate, hunk))
    ? "suggested"
    : "verified_pending_cross_check";
}

const REOPENED_STATES: ReadonlySet<DocumentFreshnessCandidateState> = new Set([
  "generated",
  "verified",
  "verified_pending_cross_check",
  "suggested",
  "partially_applied",
]);

/**
 * An open candidate as a knowledge store view holds it: its user-owned bytes are proposed there. No
 * suggestion is an end in a view, whether the candidate predates the field or an earlier version
 * returned a proposed candidate to `suggested` after a rollback: it applies when nothing needs a cross-check, and
 * otherwise waits for one; one that was never checked kept no check input, so recovery drafts it
 * again (`documentFreshnessCandidateNeedsRegeneration`). Any other candidate is returned unchanged.
 */
export function documentFreshnessProposedCandidate(
  candidate: DocumentFreshnessCandidateV1,
): DocumentFreshnessCandidateV1 {
  if (!REOPENED_STATES.has(candidate.state)) return candidate;
  const proposed = { ...candidate, userOwnedBytes: "proposed" as const };
  if (candidate.state !== "suggested")
    return candidate.userOwnedBytes === "proposed" ? candidate : proposed;
  return {
    ...proposed,
    state:
      candidate.operation === "edit"
        ? documentFreshnessVerifiedState(proposed)
        : "verified_pending_cross_check",
  };
}

/**
 * Independent agreeing checks the candidate needs before Lervo applies it: two when an archive,
 * a safety or policy hunk, or a user-owned statement hunk needs the cross-check; otherwise one.
 */
export function documentFreshnessCandidateRequiredAgreements(
  candidate: Pick<DocumentFreshnessCandidateV1, "operation" | "hunks" | "archive">,
): 1 | 2 {
  if (candidate.operation === "archive") return 2;
  return candidate.hunks.some(
    (hunk) =>
      hunk.crossCheckRequired &&
      documentFreshnessRequiredAgreements({
        ownership: hunk.ownership,
        changeClass: hunk.changeClass,
        operation: "edit",
      }) === 2,
  )
    ? 2
    : 1;
}
