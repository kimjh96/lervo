import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  buildDocumentFreshnessCandidate,
  documentFreshnessFindingActionable,
  documentFreshnessResponseContract,
  filesystemDocumentFreshnessOracle,
  freshnessReferenceMissing,
  recordSynchronousGitProcess,
  reviewIntervalOnlyFreshnessCandidate,
  stableId,
  type DocumentFreshnessCandidateV1,
  type DocumentFreshnessDependencyWitness,
  type DocumentFreshnessOwnership,
  type DocumentFreshnessPolicy,
  type PrioritizedDocumentFreshnessFinding,
} from "@lervo/repository-knowledge";

import { applyVerifiedFreshness } from "./freshness-auto-apply.js";
import {
  freshnessCrossCheckPending,
  prepareFreshnessCrossCheck,
  runFreshnessCrossCheck,
} from "./freshness-cross-check.js";
import {
  freshnessBundleBytes,
  type FreshnessEvidenceBundleV1,
  type FreshnessRegenerationEvidence,
} from "./freshness-evidence-bundle.js";
import { recordFreshnessCandidateOutcome } from "./freshness-events.js";
import {
  freshnessCallAbandoned,
  generateFreshnessProposal,
  type FreshnessGenerationContext,
} from "./freshness-generation.js";
import { writeFreshnessCandidate } from "./freshness-state-store.js";
import {
  captureFreshnessDependencies,
  freshnessDependenciesCurrent,
} from "./freshness-dependencies.js";
import { settleFreshnessAssessment } from "./freshness-assessment.js";
import { buildBoundedFreshnessBundle } from "./freshness-request-bound.js";

const MAXIMUM_INBOUND_DOCUMENTS = 8_192;

/**
 * ADR-0751: a request no call is made for. `freshness_request_over_budget`: the request, with its
 * document windowed and its evidence shrunk, is still estimated over the candidate's budget.
 * `freshness_evidence_truncated`: the evidence was cut to fit, and the finding has no missing
 * reference, so the call could answer `no_change_needed`, which truncated evidence never settles.
 */
export type FreshnessRequestDeferral =
  "freshness_request_over_budget" | "freshness_evidence_truncated";

export type FreshnessFindingOutcome =
  | { status: "deferred"; reason: string; tokensObserved?: number }
  | {
      status: "evidence_deferred";
      reason:
        | "freshness_evidence_unavailable"
        | "freshness_evidence_incomplete"
        | FreshnessRequestDeferral;
      receiptHash: string;
      nextCursor: string | null;
    }
  | { status: "candidate"; candidate: DocumentFreshnessCandidateV1; tokensObserved: number };

/** Tracked Markdown documents other than the archived one, read only for an archive proposal. */
function inboundMarkdown(
  root: string,
  documentPath: string,
): Array<{ path: string; content: string }> {
  recordSynchronousGitProcess(["ls-files"]);
  const listed = execFileSync("git", ["-C", root, "ls-files", "-z", "--", "*.md"], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  })
    .split("\0")
    .filter((path) => path !== "" && path !== documentPath)
    .slice(0, MAXIMUM_INBOUND_DOCUMENTS);
  return listed.flatMap((path) => {
    try {
      return [{ path, content: readFileSync(resolve(root, path), "utf8") }];
    } catch {
      return [];
    }
  });
}

/** Why a built request is not sent (ADR-0751), or null when every answer it may get can settle. */
function freshnessRequestDeferral(
  bundle: FreshnessEvidenceBundleV1,
  estimatedTokens: number,
  maximumTokens: number,
): FreshnessRequestDeferral | null {
  if (estimatedTokens > maximumTokens) return "freshness_request_over_budget";
  if (bundle.evidenceTruncated && bundle.unresolvedReferences.length === 0)
    return "freshness_evidence_truncated";
  return null;
}

/**
 * The deferral of a stored bundle no call is made for, or the dependency witness to send it with:
 * no call is made when its evidence is not ready, its dependencies are not witnessed as current, or
 * no answer to it could settle.
 */
async function admitRequest(input: {
  root: string;
  bundle: FreshnessEvidenceBundleV1;
  dependencyWitness: DocumentFreshnessDependencyWitness | null;
  receiptHash: string;
  estimatedTokens: number;
  maximumTokens: number;
}): Promise<
  { withheld: FreshnessFindingOutcome } | { dependencyWitness: DocumentFreshnessDependencyWitness }
> {
  const { bundle, dependencyWitness, receiptHash } = input;
  const withheld = (
    reason: Extract<FreshnessFindingOutcome, { status: "evidence_deferred" }>["reason"],
    nextCursor: string | null = null,
  ) => ({ withheld: { status: "evidence_deferred", reason, receiptHash, nextCursor } as const });
  if (bundle.coverage.status !== "ready")
    return withheld(
      bundle.coverage.status === "unavailable"
        ? "freshness_evidence_unavailable"
        : "freshness_evidence_incomplete",
      bundle.coverage.nextCursor,
    );
  if (
    dependencyWitness === null ||
    !(await freshnessDependenciesCurrent(input.root, dependencyWitness))
  )
    return withheld("freshness_evidence_unavailable");
  const unsent = freshnessRequestDeferral(bundle, input.estimatedTokens, input.maximumTokens);
  return unsent === null ? { dependencyWitness } : withheld(unsent);
}

/** Runs the generation call and reports what it spent. */
async function proposeWithinBudget(input: {
  context: FreshnessGenerationContext;
  bundle: FreshnessEvidenceBundleV1;
  generationId: string;
  maximumTokens: number;
}) {
  const generated = await generateFreshnessProposal({
    context: input.context,
    source: input.bundle,
    generationId: input.generationId,
  });
  if (generated.status === "deferred")
    return {
      deferred: {
        status: "deferred",
        reason: generated.reason,
        ...(freshnessCallAbandoned(generated) ? { tokensObserved: input.maximumTokens } : {}),
      } satisfies FreshnessFindingOutcome,
    };
  // Unobserved usage is charged at the per-candidate bound so the daily budget stays a ceiling.
  return { generated, tokensObserved: generated.usage?.totalTokens ?? input.maximumTokens };
}

/**
 * Turns one admitted finding into a stored candidate: bundle the evidence into CAS, run the
 * governed provider call, build and verify the candidate, run its Tier 0 cross-check in separate
 * sessions, record its events, and let Lervo apply what the cross-check agreed (ADR-0561). A
 * deferred generation writes nothing and leaves the finding for a later cycle. A regeneration
 * carries the previous failure's reasons as evidence.
 */
export async function generateFreshnessCandidate(input: {
  context: FreshnessGenerationContext;
  entry: PrioritizedDocumentFreshnessFinding;
  content: Buffer;
  documentOwnership: DocumentFreshnessOwnership;
  attempt: number;
  policy: DocumentFreshnessPolicy;
  autoApply?: boolean;
  evidenceCursor?: string;
  predecessorCandidateId?: string;
  regeneration?: FreshnessRegenerationEvidence;
}): Promise<FreshnessFindingOutcome> {
  const { context, entry } = input;
  const storage = context.storage;
  const root = storage.paths.repositoryRoot;
  const now = context.now().toISOString();
  const oracle = filesystemDocumentFreshnessOracle(root);
  const shared = {
    finding: entry.finding,
    priorityClass: entry.priorityClass,
    source: new Uint8Array(input.content),
    currentHash: entry.finding.documentHash,
    documentOwnership: input.documentOwnership,
    evidenceTruncated: false,
    policy: input.policy,
    oracle,
    inboundDocuments: () => inboundMarkdown(root, entry.finding.documentPath),
    now,
  };
  let candidate: DocumentFreshnessCandidateV1;
  let tokensObserved = 0;
  if (!documentFreshnessFindingActionable(entry.finding)) {
    candidate = reviewIntervalOnlyFreshnessCandidate({
      ...shared,
      generationId: stableId("kfg", {
        finding: entry.finding.findingDigest,
        attempt: input.attempt,
      }),
      bundleHash: entry.finding.findingDigest,
    });
    const dependencyWitness = await captureFreshnessDependencies({
      root,
      finding: entry.finding,
      evidence: [],
    });
    if (dependencyWitness !== null && !entry.finding.references.some(freshnessReferenceMissing)) {
      candidate = { ...candidate, dependencyWitness };
      candidate = await settleFreshnessAssessment({
        context,
        candidate,
        revision: entry.finding.currentRevision,
        reviewerIdentity: "lervo/deterministic-reference-and-interval/v1",
      });
    }
  } else {
    const { bundle, evidence, estimatedTokens } = await buildBoundedFreshnessBundle({
      repositoryRoot: root,
      finding: entry.finding,
      content: input.content,
      maximumTokens: input.policy.maximumTokensPerCandidate,
      ...(input.evidenceCursor === undefined ? {} : { cursor: input.evidenceCursor }),
      ...(input.regeneration === undefined ? {} : { regeneration: input.regeneration }),
    });
    const captured = await captureFreshnessDependencies({
      root,
      finding: entry.finding,
      evidence: bundle.evidence,
    });
    if (captured !== null) bundle.dependencyWitness = captured;
    const stored = await storage.artifacts.put(freshnessBundleBytes(bundle));
    const admission = await admitRequest({
      root,
      bundle,
      dependencyWitness: captured,
      receiptHash: stored.contentHash,
      estimatedTokens,
      maximumTokens: input.policy.maximumTokensPerCandidate,
    });
    if ("withheld" in admission) return admission.withheld;
    const { dependencyWitness } = admission;
    const generationId = stableId("kfg", {
      finding: entry.finding.findingDigest,
      bundle: stored.contentHash,
      attempt: input.attempt,
    });
    const proposed = await proposeWithinBudget({
      context,
      bundle,
      generationId,
      maximumTokens: input.policy.maximumTokensPerCandidate,
    });
    if ("deferred" in proposed) return proposed.deferred;
    const { generated } = proposed;
    tokensObserved = proposed.tokensObserved;
    candidate = buildDocumentFreshnessCandidate({
      ...shared,
      generationId,
      bundleHash: stored.contentHash,
      // ADR-0604: the same contract the call sent maps cited references back to exact hashes.
      proposal:
        generated.status === "generated"
          ? documentFreshnessResponseContract(bundle.evidence).parse(generated.value)
          : null,
      evidence,
      evidenceTruncated: bundle.evidenceTruncated,
      tokensObserved,
      estimatedTokens,
    });
    const predecessorCandidateId =
      input.predecessorCandidateId ?? input.regeneration?.predecessorCandidateId;
    candidate = {
      ...candidate,
      dependencyWitness,
      ...(predecessorCandidateId === undefined ? {} : { predecessorCandidateId }),
      ...(candidate.operation === "no_change_needed" && candidate.state === "verified"
        ? { state: "generated" as const }
        : {}),
    };
    if (!(await freshnessDependenciesCurrent(root, dependencyWitness)))
      candidate = {
        ...candidate,
        state: "superseded",
        rejection: {
          reasonCode: "source_changed",
          rejectorKind: "deterministic",
          contestedHunkIds: [],
        },
      };
    candidate = await prepareFreshnessCrossCheck({
      storage,
      candidate,
      source: shared.source,
      evidence,
    });
  }
  await writeFreshnessCandidate(root, candidate);
  recordFreshnessCandidateOutcome({
    storage,
    candidate,
    documentHash: entry.finding.documentHash,
    occurredAt: now,
  });
  if (freshnessCrossCheckPending(candidate)) {
    const checked = await runFreshnessCrossCheck({
      context,
      candidate,
      maximumTokens: input.policy.maximumTokensPerCandidate,
    });
    candidate = checked.candidate;
    tokensObserved += checked.tokensObserved;
  }
  if (input.autoApply !== false) candidate = await applyVerifiedFreshness(context, candidate);
  return { status: "candidate", candidate, tokensObserved };
}
