import {
  applyDocumentFreshnessArchive,
  planDocumentFreshnessArchive,
} from "./document-freshness-archive.js";
import {
  documentFreshnessCheckFailure,
  runDocumentFreshnessChecks,
} from "./document-freshness-checks.js";
import {
  classifyDocumentFreshnessHunk,
  documentFreshnessCrossCheckRequired,
  documentFreshnessRangeOwnership,
} from "./document-freshness-classification.js";
import {
  documentFreshnessUserOwnedChange,
  documentFreshnessVerifiedState,
} from "./document-freshness-candidate-state.js";
import type {
  DocumentFreshnessCandidateV1,
  DocumentFreshnessCheckResult,
  DocumentFreshnessFindingV1,
  DocumentFreshnessHunk,
  DocumentFreshnessOwnership,
  DocumentFreshnessPolicy,
  DocumentFreshnessPriorityClass,
  DocumentFreshnessRejection,
} from "./document-freshness-contract.js";
import {
  applyDocumentFreshnessHunks,
  locateDocumentFreshnessHunks,
} from "./document-freshness-hunks.js";
import type { DocumentFreshnessTreeOracle } from "./document-freshness-references.js";
import type { DocumentFreshnessProposal } from "./document-freshness-response.js";
import { canonicalJson, sha256, stableId } from "./integrity.js";

/** One bundle evidence item: its coordinate and the text factual tokens are matched against. */
export interface DocumentFreshnessEvidenceItem {
  path: string;
  hash: string;
  text: string;
}

export interface DocumentFreshnessCandidateInput {
  finding: DocumentFreshnessFindingV1;
  priorityClass: DocumentFreshnessPriorityClass;
  generationId: string;
  bundleHash: string;
  source: Uint8Array;
  currentHash: string;
  documentOwnership: DocumentFreshnessOwnership;
  /** Null when the provider response failed the response contract. */
  proposal: DocumentFreshnessProposal | null;
  evidence: readonly DocumentFreshnessEvidenceItem[];
  evidenceTruncated: boolean;
  tokensObserved: number;
  /** The request's estimate when it was judged before the call; over the bound, no call was made. */
  estimatedTokens?: number;
  policy: DocumentFreshnessPolicy;
  oracle: DocumentFreshnessTreeOracle;
  /** Other current Markdown documents, read only when the proposal is an archive. */
  inboundDocuments: () => Array<{ path: string; content: string }>;
  now: string;
}

function baseCandidate(
  input: DocumentFreshnessCandidateInput,
): Omit<DocumentFreshnessCandidateV1, "candidateId"> {
  return {
    schemaVersion: 1,
    generationId: input.generationId,
    findingDigest: input.finding.findingDigest,
    bundleHash: input.bundleHash,
    documentPath: input.finding.documentPath,
    sourceHash: sha256(input.source),
    priorityClass: input.priorityClass,
    operation: input.proposal?.operation ?? "edit",
    hunks: [],
    archive: null,
    explanation: null,
    reasonsAddressed: [...input.finding.reasons],
    authorityRequired: "none",
    state: "generated",
    checks: [],
    crossCheck: "not_required",
    evidenceCount: input.evidence.length,
    evidenceTruncated: input.evidenceTruncated,
    beforeBytesRef: null,
    afterHash: null,
    appliedHash: null,
    appliedHunkIds: [],
    pendingHunkIds: [],
    tokensObserved: input.tokensObserved,
    rejection: null,
    approval: null,
    commitHash: null,
    acknowledgedAt: null,
    detectedAt: input.finding.detectedAt,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

/** Identifier over the generation attempt and decision content, never time or token count. */
export function documentFreshnessCandidateId(
  candidate: Omit<DocumentFreshnessCandidateV1, "candidateId">,
): string {
  return stableId("kfresh", {
    generationId: candidate.generationId,
    findingDigest: candidate.findingDigest,
    documentPath: candidate.documentPath,
    sourceHash: candidate.sourceHash,
    operation: candidate.operation,
    hunks: candidate.hunks.map((hunk) => [hunk.range, hunk.replacement]),
    archive: candidate.archive?.targetPath ?? null,
    explanation: candidate.explanation,
    rejection: candidate.rejection?.reasonCode ?? null,
  });
}

function finish(
  candidate: Omit<DocumentFreshnessCandidateV1, "candidateId">,
): DocumentFreshnessCandidateV1 {
  return { candidateId: documentFreshnessCandidateId(candidate), ...candidate };
}

function rejected(
  candidate: Omit<DocumentFreshnessCandidateV1, "candidateId">,
  rejection: DocumentFreshnessRejection,
  checks: DocumentFreshnessCheckResult[] = candidate.checks,
): DocumentFreshnessCandidateV1 {
  return finish({ ...candidate, state: "rejected", rejection, checks });
}

function editCandidate(
  input: DocumentFreshnessCandidateInput,
  proposal: DocumentFreshnessProposal,
  base: Omit<DocumentFreshnessCandidateV1, "candidateId">,
): DocumentFreshnessCandidateV1 {
  const location = locateDocumentFreshnessHunks(
    input.source,
    proposal.hunks.map((hunk) => hunk.before),
  );
  if (location.status === "invalid")
    return rejected(base, {
      reasonCode: "candidate_invalid",
      rejectorKind: "deterministic",
      contestedHunkIds: [],
    });
  const sourceText = Buffer.from(input.source).toString("utf8");
  const evidence = new Map(input.evidence.map((item) => [`${item.path}\0${item.hash}`, item]));
  const hunks: DocumentFreshnessHunk[] = [];
  for (const [index, proposed] of proposal.hunks.entries()) {
    const range = location.ranges[index]!;
    const claims = proposed.claims.map((claim) => {
      const citations = claim.evidence.map((item) => ({ ...item, lineRange: null }));
      return { claimDigest: sha256(canonicalJson(claim)), text: claim.text, evidence: citations };
    });
    const citedEvidenceText = claims
      .flatMap((claim) => claim.evidence)
      .map((item) => {
        const bundled = evidence.get(`${item.path}\0${item.hash}`);
        return bundled === undefined ? "" : `${bundled.path}\n${bundled.text}`;
      })
      .join("\n");
    const ownership = documentFreshnessRangeOwnership({
      bytes: input.source,
      documentOwnership: input.documentOwnership,
      range: { startByte: range.startByte, endByte: range.endByte },
    });
    const changeClass = classifyDocumentFreshnessHunk({
      documentPath: input.finding.documentPath,
      source: sourceText,
      range,
      replacement: proposed.after,
      citedEvidenceText,
      safetyPatterns: input.policy.safetyPatterns,
    });
    const effectiveOwnership = ownership?.ownership ?? input.documentOwnership;
    hunks.push({
      hunkId: stableId("kfh", { range, replacement: proposed.after }, 16),
      range: { startByte: range.startByte, endByte: range.endByte },
      beforeHash: sha256(input.source.subarray(range.startByte, range.endByte)),
      replacement: proposed.after,
      changeClass,
      ownership: effectiveOwnership,
      managedBlockId: ownership?.managedBlockId ?? null,
      authorityRequired: "none",
      crossCheckRequired: documentFreshnessCrossCheckRequired({
        ownership: effectiveOwnership,
        changeClass,
        operation: "edit",
        policy: input.policy,
      }),
      claims,
    });
  }
  hunks.sort((left, right) => left.range.startByte - right.range.startByte);
  const output = applyDocumentFreshnessHunks(input.source, hunks);
  const checks = runDocumentFreshnessChecks({
    documentPath: input.finding.documentPath,
    source: input.source,
    sourceHash: base.sourceHash,
    currentHash: input.currentHash,
    output,
    hunks,
    finding: input.finding,
    bundleEvidence: new Set(evidence.keys()),
    policy: input.policy,
    oracle: input.oracle,
  });
  const crossCheck = hunks.some((hunk) => hunk.crossCheckRequired)
    ? ("unavailable" as const)
    : ("not_required" as const);
  const candidate = { ...base, hunks, checks, crossCheck };
  const failure = documentFreshnessCheckFailure(checks);
  if (failure !== null)
    return rejected(candidate, {
      reasonCode: failure,
      rejectorKind: "deterministic",
      contestedHunkIds: [],
    });
  return finish({
    ...candidate,
    afterHash: sha256(output),
    // AGENTS.md invariant 5: user-owned hunks stay a suggestion; managed hunks may still apply.
    state: documentFreshnessVerifiedState(hunks, crossCheck),
    pendingHunkIds: hunks.map((hunk) => hunk.hunkId),
  });
}

function archiveCandidate(
  input: DocumentFreshnessCandidateInput,
  proposal: DocumentFreshnessProposal,
  base: Omit<DocumentFreshnessCandidateV1, "candidateId">,
): DocumentFreshnessCandidateV1 {
  const content = Buffer.from(input.source).toString("utf8");
  const currentDocumentPath =
    proposal.currentDocumentPath !== null && input.oracle.exists(proposal.currentDocumentPath)
      ? proposal.currentDocumentPath
      : input.finding.supersededBy;
  const inboundDocuments = input.inboundDocuments();
  const plan = planDocumentFreshnessArchive({
    documentPath: input.finding.documentPath,
    content,
    historicalRoot: input.policy.historicalRoot,
    suggestedName: proposal.archiveName,
    currentDocumentPath,
    archivedOn: input.now.slice(0, 10),
    ownership: input.documentOwnership,
    inboundDocuments,
  });
  const applied = applyDocumentFreshnessArchive({
    plan,
    documentPath: input.finding.documentPath,
    content,
    inboundDocuments,
  });
  const bannerBytes = Buffer.byteLength(plan.banner, "utf8");
  const checks: DocumentFreshnessCheckResult[] = [
    {
      code: "source_hash",
      status: input.currentHash === base.sourceHash ? "passed" : "failed",
      detail: input.currentHash === base.sourceHash ? "source_current" : "source_changed",
    },
    {
      code: "outside_bytes_unchanged",
      status: input.oracle.exists(plan.targetPath) ? "failed" : "passed",
      detail: input.oracle.exists(plan.targetPath)
        ? "archive_target_exists"
        : "archive_target_free",
    },
    {
      code: "edit_bound",
      status: bannerBytes <= input.policy.maximumEditBytes ? "passed" : "failed",
      detail: `banner=${bannerBytes};inbound=${plan.inboundLinkRewrites.length};outgoing=${plan.outgoingLinkRewrites.length}`,
    },
  ];
  const crossCheckRequired = documentFreshnessCrossCheckRequired({
    ownership: input.documentOwnership,
    changeClass: null,
    operation: "archive",
    policy: input.policy,
  });
  const candidate = {
    ...base,
    archive: plan,
    checks,
    crossCheck: crossCheckRequired ? ("unavailable" as const) : ("not_required" as const),
  };
  const failure = documentFreshnessCheckFailure(checks);
  if (failure !== null)
    return rejected(candidate, {
      reasonCode: failure,
      rejectorKind: "deterministic",
      contestedHunkIds: [],
    });
  return finish({
    ...candidate,
    afterHash: sha256(applied.targetContent),
    // ADR-0561: the archive and its inbound link rewrites wait for two agreeing cross-checks; an
    // archive that writes user-owned bytes stays a suggestion (AGENTS.md invariant 5).
    state: documentFreshnessUserOwnedChange({ operation: "archive", hunks: [], archive: plan })
      ? "suggested"
      : crossCheckRequired
        ? "verified_pending_cross_check"
        : "verified",
  });
}

/**
 * Turns one provider proposal into a candidate: locate hunks by exact text, classify, apply in
 * memory, and run every deterministic check. Pure apart from the read-only tree oracle; nothing is
 * written. A consequential hunk or an archive leaves with `crossCheck: unavailable`; the runtime
 * then runs the ADR-0557 Tier 0 cross-check and settles it with
 * `settleDocumentFreshnessCrossCheck`. A `needs_owner_input` answer is rejected as
 * `candidate_invalid`: the runtime recovers evidence and regenerates once (ADR-0561).
 */
export function buildDocumentFreshnessCandidate(
  input: DocumentFreshnessCandidateInput,
): DocumentFreshnessCandidateV1 {
  const base = baseCandidate(input);
  if (
    input.tokensObserved > input.policy.maximumTokensPerCandidate ||
    (input.estimatedTokens ?? 0) > input.policy.maximumTokensPerCandidate
  )
    return rejected(base, {
      reasonCode: "freshness_budget_exhausted",
      rejectorKind: "budget",
      contestedHunkIds: [],
    });
  const proposal = input.proposal;
  if (proposal === null)
    return rejected(base, {
      reasonCode: "candidate_invalid",
      rejectorKind: "deterministic",
      contestedHunkIds: [],
    });
  if (proposal.operation === "no_change_needed")
    return finish({ ...base, explanation: proposal.explanation, state: "verified" });
  if (proposal.operation === "needs_owner_input")
    return rejected(
      { ...base, explanation: proposal.explanation },
      { reasonCode: "candidate_invalid", rejectorKind: "deterministic", contestedHunkIds: [] },
    );
  if (proposal.operation === "archive") return archiveCandidate(input, proposal, base);
  return editCandidate(input, proposal, base);
}

/** The deterministic outcome for a finding whose only reason is an elapsed review interval. */
export function reviewIntervalOnlyFreshnessCandidate(
  input: Omit<DocumentFreshnessCandidateInput, "proposal" | "tokensObserved" | "evidence">,
): DocumentFreshnessCandidateV1 {
  return finish({
    ...baseCandidate({ ...input, proposal: null, tokensObserved: 0, evidence: [] }),
    operation: "no_change_needed",
    explanation: "Only the review interval elapsed; no connected evidence changed.",
    state: "verified",
  });
}
