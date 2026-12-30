/**
 * Document freshness contract (ADR-0463): the finding the loop consumes, the candidate it
 * produces, the classes and states that decide authority, and the stable failure codes. Every
 * type here is data; decisions live in the neighbouring `document-freshness-*` modules.
 */

export type DocumentFreshnessReason =
  | "connected_path_changed"
  | "connected_path_deleted"
  | "reference_target_missing"
  | "review_interval_elapsed"
  | "managed_input_changed"
  | "superseded_by"
  /** ADR-0716: a document this document names was superseded, amended, or became suspect. */
  | "related_document_changed"
  /** ADR-0716: a CLI command or command group this document names left the catalog. */
  | "connected_command_removed"
  /** ADR-1066: the document states a code name its sources held and hold no more. */
  | "code_name_removed";

export type DocumentFreshnessPublicationGroup =
  "entrypoint" | "canonical" | "historical" | "generated" | "other";

export interface DocumentFreshnessPathChange {
  path: string;
  /** `sha256` of the Git object at the verified revision, or null when absent there. */
  beforeHash: string | null;
  /** `sha256` of the Git object at the current revision, or null when absent there. */
  afterHash: string | null;
  disposition: "modified" | "deleted" | "added" | "renamed";
  renamedTo: string | null;
}

export interface DocumentFreshnessReference {
  line: number;
  target: string;
  kind: "link" | "path_mention";
  symbol: string | null;
  resolved: boolean;
  /**
   * ADR-0944: an unresolved link that names a place outside the repository. Present only when true,
   * so every other finding keeps its digest.
   */
  outside?: true;
  /**
   * ADR-0558: true for an unresolved path mention or `outside` link whose target no commit
   * reachable from HEAD ever contained. It was never removed, so it is not stale.
   */
  neverTracked: boolean;
}

/**
 * Where a finding came from. ADR-0716: `document_suspect` is a queued relation suspicion; the
 * ADR-0464 `document_stale` source is no longer produced and stays readable on older records.
 */
export type DocumentFreshnessFindingSource =
  | "document_suspect"
  | "document_stale"
  | "entrypoint_reference_missing"
  | "markdown_link_target_missing"
  /** ADR-1066: no source holds a name the sources held when the document's line was written. */
  | "code_name_missing";

/** ADR-1066: a code name a document still states after its sources lost it. */
export interface DocumentFreshnessRemovedName {
  name: string;
  /** One-based line in the document. */
  line: number;
  /** A source that held the name at `writtenIn`, the commit that wrote the line. */
  heldIn: string;
  writtenIn: string;
}

/** ADR-0716: one queued suspicion behind a finding; it names what changed, never document text. */
export interface DocumentFreshnessFindingSuspicion {
  reason: string;
  /** The named node, such as `path:packages/cli/`. */
  target: string;
  /** One-based line in the document, or zero when the evidence is in another document. */
  line: number;
  via: string | null;
}

export interface DocumentFreshnessNamedObject {
  path: string;
  /** `sha256` of the object name, or null when nothing stands at the path. */
  objectHash: string | null;
}

export interface DocumentFreshnessFindingV1 {
  schemaVersion: 1;
  /** `sha256` of the canonical finding without `detectedAt`. */
  findingDigest: string;
  sources: DocumentFreshnessFindingSource[];
  documentPath: string;
  documentHash: string;
  verifiedRevision: string | null;
  currentRevision: string;
  reasons: DocumentFreshnessReason[];
  connectedPathChanges: DocumentFreshnessPathChange[];
  references: DocumentFreshnessReference[];
  publicationGroup: DocumentFreshnessPublicationGroup;
  supersededBy: string | null;
  /** Additive (ADR-0716): the queued suspicions this finding carries; absent on older findings. */
  suspicions?: DocumentFreshnessFindingSuspicion[];
  /**
   * Additive (ADR-1117): when the suspicion was raised, so an answer never closes a later one.
   * Like the revision, it is not part of the finding's identity.
   */
  suspicionRaisedAt?: string;
  /** Additive (ADR-1066): the removed code names the document states; absent when it states none. */
  removedNames?: DocumentFreshnessRemovedName[];
  /**
   * Additive (ADR-1117): the paths a reason names without a path change, as the change left them, so
   * the same reason about other content is another finding. Absent when every reason has its change.
   */
  namedObjects?: DocumentFreshnessNamedObject[];
  detectedAt: string;
}

export type DocumentFreshnessPriorityClass = "safety" | "entrypoint" | "canonical" | "other";
export type DocumentFreshnessOperation =
  "edit" | "archive" | "no_change_needed" | "needs_owner_input";
export type DocumentFreshnessChangeClass = "factual_reference" | "statement" | "safety_or_policy";
export type DocumentFreshnessOwnership = "lervo_managed" | "user_owned";
/**
 * ADR-0561: Lervo applies every freshness change itself after the independent cross-check, so no
 * hunk or candidate needs an authority. Records written before ADR-0561 may still carry
 * `principal_mandate` or `owner`; readers ignore the value.
 */
export type DocumentFreshnessAuthority = "none";
export type DocumentFreshnessCrossCheck =
  "not_required" | "agreement" | "material_disagreement" | "unavailable";

/**
 * `verified_pending_cross_check` means every deterministic check passed but a hunk or archive that
 * needs Tier 0 has no agreement yet because the call was unavailable; Lervo retries the call with
 * backoff (ADR-0561). A candidate whose cross-check call has not settled stays `generated`.
 * `waiting_authority` is never written after ADR-0561; recovery supersedes older records.
 */
export type DocumentFreshnessCandidateState =
  | "generated"
  | "verified"
  | "verified_pending_cross_check"
  | "waiting_authority"
  /**
   * ADR-0561 with AGENTS.md invariant 5: a verified change to user-owned bytes in a checkout.
   * Lervo never applies it; it stays as a suggestion the owner can apply by hand until the document changes.
   */
  | "suggested"
  | "applied"
  | "partially_applied"
  | "rejected"
  | "superseded"
  | "reverted";

export const documentFreshnessCheckCodes = [
  "source_hash",
  "outside_bytes_unchanged",
  "commonmark_structure",
  "references_resolve",
  "missing_references_resolved",
  "claims_bound",
  "edit_bound",
  "entrypoint_bounds",
  "writing_contract",
] as const;
export type DocumentFreshnessCheckCode = (typeof documentFreshnessCheckCodes)[number];

export interface DocumentFreshnessCheckResult {
  code: DocumentFreshnessCheckCode;
  status: "passed" | "failed";
  detail: string;
}

export const documentFreshnessFailureCodes = [
  "claim_unbound",
  "reference_unresolved",
  "outside_bytes_changed",
  "cross_check_disagreement",
  "source_changed",
  "freshness_budget_exhausted",
  "revert_conflict",
  "freshness_hold_active",
  "candidate_invalid",
  "owner_rejected",
  "write_failed",
  /** ADR-0716: the candidate's document is a record, which is never refreshed for freshness. */
  "document_kind_record",
] as const;
export type DocumentFreshnessFailureCode = (typeof documentFreshnessFailureCodes)[number];

export interface DocumentFreshnessEvidenceCitation {
  path: string;
  hash: string;
  lineRange: [number, number] | null;
}

export interface DocumentFreshnessClaim {
  claimDigest: string;
  text: string;
  evidence: DocumentFreshnessEvidenceCitation[];
}

export interface DocumentFreshnessHunk {
  hunkId: string;
  range: { startByte: number; endByte: number };
  beforeHash: string;
  replacement: string;
  changeClass: DocumentFreshnessChangeClass;
  ownership: DocumentFreshnessOwnership;
  /** The `lervo_v1` block holding the range, when the hunk is inside one. */
  managedBlockId: string | null;
  authorityRequired: DocumentFreshnessAuthority;
  /** True when the hunk needs a Tier 0 cross-check before any authority may apply it. */
  crossCheckRequired: boolean;
  claims: DocumentFreshnessClaim[];
}

export interface DocumentFreshnessLinkRewrite {
  path: string;
  line: number;
  from: string;
  to: string;
}

export interface DocumentFreshnessArchivePlan {
  targetPath: string;
  banner: string;
  /** Links in other documents that pointed at the archived document. */
  inboundLinkRewrites: DocumentFreshnessLinkRewrite[];
  /** The archived document's own relative links, kept resolving after the move. */
  outgoingLinkRewrites: DocumentFreshnessLinkRewrite[];
  ownership: DocumentFreshnessOwnership;
  /** Content hash of every other document the archive rewrites, bound at verification. */
  inboundSourceHashes: Record<string, string>;
}

export interface DocumentFreshnessRejection {
  reasonCode: DocumentFreshnessFailureCode;
  rejectorKind: "deterministic" | "cross_check" | "proxy" | "owner" | "budget";
  contestedHunkIds: string[];
}

/**
 * Who applied the change. Since ADR-0561 Lervo applies every change as `lervo_managed`, with the
 * agreeing cross-check runs as `reviewer`; `principal_mandate` and `owner` remain for older records.
 */
export interface DocumentFreshnessApproval {
  approvalSource: "lervo_managed" | "principal_mandate" | "owner";
  approvalRef: string;
  reviewer: string | null;
  approvedAt: string;
}

/** One reviewer verdict for one hunk; `reason` is short reviewer prose kept only in the store. */
export interface DocumentFreshnessCrossCheckVerdict {
  hunkId: string;
  verdict: "agree" | "disagree";
  reason: string;
}

/**
 * Why a required cross-check has no outcome. None is ever read as agreement. Lervo retries the
 * call with backoff, except `freshness_budget_exhausted`, which rejects the candidate (ADR-0561).
 */
export type DocumentFreshnessCrossCheckUnavailableReason =
  | "freshness_budget_exhausted"
  | "knowledge_authority_unavailable"
  | "knowledge_capacity_unavailable"
  | "knowledge_provider_paused"
  | "provider_not_admitted"
  | "cross_check_input_unavailable"
  | "cross_check_provider_failed"
  | "cross_check_usage_unavailable"
  | "cross_check_response_invalid";

/**
 * The ADR-0557 Tier 0 record on a candidate. `pending` means the input is in CAS and the call has
 * not settled; `settled` carries the outcome. `runId` is the cross-check call's ADR-0459 run and
 * the `deliberationRunId` of the `verified` event. Prompts and inputs never leave CAS.
 */
export interface DocumentFreshnessCrossCheckReview {
  status: "pending" | "settled";
  inputHash: string | null;
  runId: string | null;
  reviewerProvider: "codex" | "claude" | null;
  outcome: DocumentFreshnessCrossCheck | null;
  unavailableReason: DocumentFreshnessCrossCheckUnavailableReason | null;
  verdicts: DocumentFreshnessCrossCheckVerdict[];
  tokensObserved: number;
  deferrals: number;
  settledAt: string | null;
  /** Additive (ADR-0561): earlier unavailable settlements of this candidate's cross-check. */
  retries?: number;
}

export interface DocumentFreshnessCandidateV1 {
  schemaVersion: 1;
  candidateId: string;
  /** Correlates the provider call's ADR-0459 usage record (`turnEventId`). */
  generationId: string;
  findingDigest: string;
  bundleHash: string;
  /** Additive reader contract. Legacy candidates have no complete dependency witness. */
  dependencyWitness?: import("./document-freshness-assessment.js").DocumentFreshnessDependencyWitness;
  assessmentReceiptHash?: string;
  predecessorCandidateId?: string;
  documentPath: string;
  sourceHash: string;
  priorityClass: DocumentFreshnessPriorityClass;
  operation: DocumentFreshnessOperation;
  hunks: DocumentFreshnessHunk[];
  archive: DocumentFreshnessArchivePlan | null;
  /**
   * Bounded to 1 KiB; only for `no_change_needed` and `needs_owner_input`. The wire name
   * `needs_owner_input` is kept for event compatibility; since ADR-0561 it means the evidence did
   * not determine the new value, and Lervo recovers evidence instead of asking the owner.
   */
  explanation: string | null;
  /**
   * Additive (ADR-1119): why the independent review did not accept a `no_change_needed` answer, in
   * the reviewer's words. It is evidence for the next question about the finding and never enters
   * an event.
   */
  reviewDisagreement?: string;
  reasonsAddressed: DocumentFreshnessReason[];
  authorityRequired: DocumentFreshnessAuthority;
  state: DocumentFreshnessCandidateState;
  checks: DocumentFreshnessCheckResult[];
  crossCheck: DocumentFreshnessCrossCheck;
  /** Additive: absent on candidates created before Tier 0 existed. */
  crossCheckReview?: DocumentFreshnessCrossCheckReview;
  /**
   * Additive (ADR-0561): earlier settled rounds that agreed, when the candidate needs two
   * independent agreeing checks. `crossCheckReview` is always the latest round.
   */
  crossCheckRounds?: DocumentFreshnessCrossCheckReview[];
  /**
   * Additive (ADR-0914): the part of `tokensObserved` charged for cross-check calls that settled
   * `unavailable` and wait for a retry. It bought no answer, so a round's bound leaves it out.
   */
  crossCheckUnansweredTokens?: number;
  /**
   * Additive (ADR-0687): `proposed` on a candidate made in a knowledge store view, where an apply
   * only becomes a document proposal, so its user-owned bytes are cross-checked and applied like any
   * other. Absent means they stay a suggestion (AGENTS.md invariant 5).
   */
  userOwnedBytes?: "proposed";
  evidenceCount: number;
  evidenceTruncated: boolean;
  /**
   * Additive (ADR-0754): how many requests a `no_change_needed` answer was asked over, one page of
   * whole changed-path evidence each. Absent means one request. The candidate's budget and its
   * independent review are this many requests.
   */
  requestPages?: number;
  /**
   * Additive (ADR-0791): the content hashes of the pages whose independent review agreed on an
   * earlier day, so a review that today's budget could not finish resumes at the next page.
   */
  reviewedPages?: string[];
  /** CAS reference of the exact source bytes, written before any apply. */
  beforeBytesRef: string | null;
  /** Hash of the full verified output with every hunk applied. */
  afterHash: string | null;
  /** Hash of the document after the latest apply; null until something was applied. */
  appliedHash: string | null;
  appliedHunkIds: string[];
  pendingHunkIds: string[];
  tokensObserved: number;
  rejection: DocumentFreshnessRejection | null;
  approval: DocumentFreshnessApproval | null;
  commitHash: string | null;
  acknowledgedAt: string | null;
  detectedAt: string;
  createdAt: string;
  updatedAt: string;
  /**
   * Additive (ADR-0631): present only on a reverse header candidate, which inserts the missing
   * reverse lines of a decision record without a provider call.
   */
  mechanical?: import("./document-reverse-header-candidate.js").DocumentFreshnessMechanicalEdit;
}

/**
 * Why Lervo holds a finding as its own unresolved debt (ADR-0561). It is shown in health with its
 * age and retried with backoff; it is never owner work.
 */
export type DocumentFreshnessDebtReason =
  "cross_check_disagreement_repeated" | "freshness_evidence_undetermined" | "budget_exceeded";

export interface DocumentFreshnessDebt {
  findingDigest: string;
  documentPath: string;
  /** The latest candidate that left the finding unresolved. */
  candidateId: string;
  reason: DocumentFreshnessDebtReason;
  since: string;
  /** Consecutive failed attempts in this debt; each doubles the backoff. */
  attempts: number;
  retryAt: string;
}

export interface DocumentFreshnessHold {
  schemaVersion: 1;
  findingDigest: string;
  documentPath: string;
  candidateId: string;
  reason: "reverted" | "not_stale";
  until: string;
}

export interface DocumentFreshnessPolicy {
  enabled: boolean;
  safetyPatterns: string[];
  maximumCandidatesPerCycle: number;
  maximumTokensPerCandidate: number;
  maximumTokensPerDay: number;
  maximumEditRatio: number;
  maximumEditBytes: number;
  historicalRoot: string;
  holdDays: number;
  crossCheck: "required_for_consequential" | "always" | "never";
  /** ADR-0716: roots whose documents are records, never suspect, notified, or refreshed. */
  recordRoots: string[];
  /** ADR-0716: the distinct areas a living document's links must reach to be a summary. */
  summaryMinimumAreas: number;
}

export const defaultDocumentFreshnessPolicy: DocumentFreshnessPolicy = {
  enabled: true,
  safetyPatterns: [
    "risk",
    "limit",
    "leverage",
    "loss",
    "credential",
    "secret",
    "deploy",
    "production",
    "live",
  ],
  maximumCandidatesPerCycle: 3,
  maximumTokensPerCandidate: 30_000,
  maximumTokensPerDay: 150_000,
  maximumEditRatio: 0.25,
  maximumEditBytes: 4_096,
  historicalRoot: "docs/archive",
  holdDays: 7,
  crossCheck: "required_for_consequential",
  recordRoots: [
    "docs/decisions",
    "docs/adr",
    "docs/evidence",
    "docs/research",
    "docs/migrations",
    ".changes",
  ],
  summaryMinimumAreas: 4,
};

export const DOCUMENT_FRESHNESS_EXPLANATION_BYTES = 1_024;
export const documentFreshnessCandidateIdPattern = /^kfresh_[a-f0-9]{24}$/u;
