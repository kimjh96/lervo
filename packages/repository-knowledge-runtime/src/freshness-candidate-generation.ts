import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  buildDocumentFreshnessCandidate,
  documentFreshnessFindingActionable,
  filesystemDocumentFreshnessOracle,
  freshnessQuestionParts,
  freshnessReferenceMissing,
  recordSynchronousGitProcess,
  reviewIntervalOnlyFreshnessCandidate,
  stableId,
  type DocumentFreshnessCandidateV1,
  type DocumentFreshnessOwnership,
  type DocumentFreshnessPolicy,
  type PrioritizedDocumentFreshnessFinding,
} from "@lervo/repository-knowledge";

import { applyVerifiedFreshness } from "./freshness-auto-apply.js";
import { freshnessUserOwnedBytes } from "./freshness-user-owned-bytes.js";
import { prepareFreshnessCrossCheck, runFreshnessCrossCheck } from "./freshness-cross-check.js";
import { freshnessCrossCheckPending } from "./freshness-cross-check-budget.js";
import {
  freshnessBundleBytes,
  type FreshnessRegenerationEvidence,
} from "./freshness-evidence-bundle.js";
import { recordFreshnessCandidateOutcome } from "./freshness-events.js";
import type { FreshnessGenerationContext } from "./freshness-generation.js";
import { writeFreshnessCandidate } from "./freshness-state-store.js";
import {
  captureFreshnessDependencies,
  freshnessDependenciesCurrent,
} from "./freshness-dependencies.js";
import { settleFreshnessAssessment } from "./freshness-assessment.js";
import { buildFreshnessRequests } from "./freshness-request-bound.js";
import {
  admitRequest,
  proposeOverPages,
  type FreshnessFindingOutcome,
  type FreshnessPageAnswers,
} from "./freshness-candidate-request.js";
import type { RecordFreshnessSpend } from "./freshness-spend-record.js";
import { FRESHNESS_WHOLE_CHANGE_REQUESTS } from "./freshness-turns.js";

export type {
  FreshnessFindingOutcome,
  FreshnessPageAnswers,
  FreshnessRequestDeferral,
} from "./freshness-candidate-request.js";

const MAXIMUM_INBOUND_DOCUMENTS = 8_192;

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

type CandidateRequestInput = Parameters<typeof generateFreshnessCandidate>[0];
type SharedCandidateInput = Omit<
  Parameters<typeof buildDocumentFreshnessCandidate>[0],
  "generationId" | "bundleHash" | "proposal" | "evidence" | "tokensObserved"
>;

/**
 * Bundles a finding's evidence into CAS, asks the governed provider over its requests, and builds
 * the candidate from the answer, or returns the outcome that withheld the call.
 */
async function proposedFreshnessCandidate(
  input: CandidateRequestInput,
  shared: SharedCandidateInput,
): Promise<
  { outcome: FreshnessFindingOutcome } | { candidate: DocumentFreshnessCandidateV1; spent: number }
> {
  const { context, entry, policy } = input;
  const root = context.storage.paths.repositoryRoot;
  const { bundle, evidence, estimatedTokens, pages } = await buildFreshnessRequests({
    repositoryRoot: root,
    finding: entry.finding,
    content: input.content,
    maximumTokens: policy.maximumTokensPerCandidate,
    maximumRequests: FRESHNESS_WHOLE_CHANGE_REQUESTS,
    ...(input.evidenceCursor === undefined ? {} : { cursor: input.evidenceCursor }),
    ...(input.regeneration === undefined ? {} : { regeneration: input.regeneration }),
  });
  const captured = await captureFreshnessDependencies({
    root,
    finding: entry.finding,
    evidence: bundle.evidence,
    listed: [
      ...bundle.directories.flatMap(({ path, listing }) => (listing === undefined ? [] : [path])),
      ...bundle.changedPaths.flatMap(({ path, renamedTo, listing }) =>
        listing === undefined ? [] : [renamedTo ?? path],
      ),
    ],
  });
  if (captured.witness !== null)
    for (const request of [bundle, ...pages]) request.dependencyWitness = captured.witness;
  const stored = await context.storage.artifacts.put(freshnessBundleBytes(bundle));
  const admission = await admitRequest({
    root,
    bundle,
    dependencies: captured,
    receiptHash: stored.contentHash,
    estimatedTokens,
    requests: pages.length,
    parts: freshnessQuestionParts(entry.finding),
    policy,
    tokensAvailable: input.tokensAvailable ?? Number.POSITIVE_INFINITY,
  });
  if ("withheld" in admission) return { outcome: admission.withheld };
  const { dependencyWitness } = admission;
  const asked = await proposeOverPages({
    context,
    findingDigest: entry.finding.findingDigest,
    attempt: input.attempt,
    bundle,
    bundleHash: stored.contentHash,
    pages,
    maximumTokens: policy.maximumTokensPerCandidate,
    ...(input.pageAnswers === undefined ? {} : { carried: input.pageAnswers }),
    ...(input.tokensAvailable === undefined ? {} : { tokensAvailable: input.tokensAvailable }),
    ...(input.recordSpend === undefined ? {} : { recordSpend: input.recordSpend }),
  });
  if ("deferred" in asked) return { outcome: asked.deferred };
  if ("carried" in asked)
    return {
      outcome: {
        status: "skipped_for_budget",
        carried: asked.carried,
        tokensObserved: asked.spent,
      },
    };
  const paged = pages.length > 1 && asked.request === bundle;
  const sent = new Set(asked.request.evidence.map((item) => `${item.path}\0${item.hash}`));
  let candidate = buildDocumentFreshnessCandidate({
    ...shared,
    // ADR-0754: a no-change answer over pages has one candidate budget per page.
    policy: paged
      ? { ...policy, maximumTokensPerCandidate: policy.maximumTokensPerCandidate * pages.length }
      : policy,
    generationId: asked.generationId,
    bundleHash: asked.requestHash,
    proposal: asked.proposal,
    evidence: evidence.filter((item) => sent.has(`${item.path}\0${item.hash}`)),
    evidenceTruncated: asked.request.evidenceTruncated,
    tokensObserved: asked.tokensObserved,
  });
  const predecessorCandidateId =
    input.predecessorCandidateId ?? input.regeneration?.predecessorCandidateId;
  candidate = {
    ...candidate,
    dependencyWitness,
    ...(paged ? { requestPages: pages.length } : {}),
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
    storage: context.storage,
    candidate,
    source: shared.source,
    evidence: evidence.filter((item) => sent.has(`${item.path}\0${item.hash}`)),
  });
  return { candidate, spent: asked.spent };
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
  /** ADR-0754: the tokens today's budget has left for this finding; unbounded when absent. */
  tokensAvailable?: number;
  /** ADR-0791: the pages earlier days answered for this finding, used for the same bundle only. */
  pageAnswers?: FreshnessPageAnswers;
  /** ADR-1025: stores each answered call's tokens at once. */
  recordSpend?: RecordFreshnessSpend;
}): Promise<FreshnessFindingOutcome> {
  const { context, entry } = input;
  const storage = context.storage;
  const root = storage.paths.repositoryRoot;
  const now = context.now().toISOString();
  const oracle = filesystemDocumentFreshnessOracle(root);
  const shared = {
    ...(await freshnessUserOwnedBytes(root)),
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
    const { witness: dependencyWitness } = await captureFreshnessDependencies({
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
    const proposed = await proposedFreshnessCandidate(input, shared);
    if ("outcome" in proposed) return proposed.outcome;
    candidate = proposed.candidate;
    tokensObserved = proposed.spent;
  }
  await writeFreshnessCandidate(root, candidate);
  recordFreshnessCandidateOutcome({
    storage,
    candidate,
    documentHash: entry.finding.documentHash,
    occurredAt: now,
  });
  if (freshnessCrossCheckPending(candidate)) {
    // Admission reserved one candidate budget; a second round's budget (ADR-0766) is paid from
    // what today has left for this finding after generation, or the round waits for a later turn.
    const checked = await runFreshnessCrossCheck({
      context,
      candidate,
      maximumTokens: input.policy.maximumTokensPerCandidate,
      ...(input.tokensAvailable === undefined
        ? {}
        : { dailyRemaining: Math.max(0, input.tokensAvailable - tokensObserved) }),
      ...(input.recordSpend === undefined ? {} : { recordSpend: input.recordSpend }),
    });
    candidate = checked.candidate;
    tokensObserved += checked.tokensObserved;
  }
  if (input.autoApply !== false) candidate = await applyVerifiedFreshness(context, candidate);
  return { status: "candidate", candidate, tokensObserved };
}
