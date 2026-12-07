// A finding's generation requests: whether a built request is sent (ADR-0751, ADR-0754) and the
// governed provider calls over its pages, with what they spent.
import {
  documentFreshnessResponseContract,
  stableId,
  type DocumentFreshnessCandidateV1,
  type DocumentFreshnessDependencyWitness,
  type DocumentFreshnessPolicy,
} from "@lervo/repository-knowledge";

import { freshnessDependenciesCurrent } from "./freshness-dependencies.js";
import {
  freshnessBundleBytes,
  type FreshnessEvidenceBundleV1,
} from "./freshness-evidence-bundle.js";
import {
  freshnessCallAbandoned,
  generateFreshnessProposal,
  type FreshnessGenerationContext,
} from "./freshness-generation.js";
import { freshnessPagedExplanation } from "./freshness-request-pages.js";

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
  | { status: "candidate"; candidate: DocumentFreshnessCandidateV1; tokensObserved: number }
  /** ADR-0754: the finding's pages cost more than today's budget has left for it. */
  | { status: "skipped_for_budget" };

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
 * no call is made when its evidence is not ready, its dependencies are not witnessed as current,
 * no answer to it could settle, or its requests cost more than a day's budget (ADR-0754). Requests
 * that today's budget left for this finding cannot pay are skipped until a later cycle.
 */
export async function admitRequest(input: {
  root: string;
  bundle: FreshnessEvidenceBundleV1;
  dependencyWitness: DocumentFreshnessDependencyWitness | null;
  receiptHash: string;
  estimatedTokens: number;
  policy: DocumentFreshnessPolicy;
  requests: number;
  tokensAvailable: number;
}): Promise<
  { withheld: FreshnessFindingOutcome } | { dependencyWitness: DocumentFreshnessDependencyWitness }
> {
  const { bundle, dependencyWitness, receiptHash, policy } = input;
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
  const unsent = freshnessRequestDeferral(
    bundle,
    input.estimatedTokens,
    policy.maximumTokensPerCandidate,
  );
  if (unsent !== null) return withheld(unsent);
  const cost = input.requests * policy.maximumTokensPerCandidate;
  if (cost > policy.maximumTokensPerDay) return withheld("freshness_request_over_budget");
  if (cost > input.tokensAvailable) return { withheld: { status: "skipped_for_budget" } };
  return { dependencyWitness };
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
 * ADR-0754: asks each request in turn. The first answer that is not a generated no-change, or that
 * used more than one request's budget, is the candidate's answer on its own request. When every
 * page of a split request answers no change, the answer is one no-change over the whole bundle.
 */
export async function proposeOverPages(input: {
  context: FreshnessGenerationContext;
  findingDigest: string;
  attempt: number;
  bundle: FreshnessEvidenceBundleV1;
  bundleHash: string;
  pages: FreshnessEvidenceBundleV1[];
  maximumTokens: number;
}) {
  const { context, findingDigest, attempt, pages } = input;
  const explanations: string[] = [];
  let spent = 0;
  for (const page of pages) {
    const requestHash =
      pages.length === 1
        ? input.bundleHash
        : (await context.storage.artifacts.put(freshnessBundleBytes(page))).contentHash;
    const generationId = stableId("kfg", { finding: findingDigest, bundle: requestHash, attempt });
    const proposed = await proposeWithinBudget({
      context,
      bundle: page,
      generationId,
      maximumTokens: input.maximumTokens,
    });
    if ("deferred" in proposed) {
      const charged = spent + (proposed.deferred.tokensObserved ?? 0);
      return {
        deferred: { ...proposed.deferred, ...(charged > 0 ? { tokensObserved: charged } : {}) },
      };
    }
    spent += proposed.tokensObserved;
    const { generated } = proposed;
    // ADR-0604: the same contract the call sent maps cited references back to exact hashes.
    const proposal =
      generated.status === "generated"
        ? documentFreshnessResponseContract(page.evidence).parse(generated.value)
        : null;
    if (
      pages.length === 1 ||
      proposal?.operation !== "no_change_needed" ||
      proposed.tokensObserved > input.maximumTokens
    )
      return {
        request: page,
        requestHash,
        generationId,
        proposal,
        tokensObserved: proposed.tokensObserved,
        spent,
      };
    explanations.push(proposal.explanation);
    if (explanations.length === pages.length)
      return {
        request: input.bundle,
        requestHash: input.bundleHash,
        generationId: stableId("kfg", {
          finding: findingDigest,
          bundle: input.bundleHash,
          attempt,
        }),
        proposal: { ...proposal, explanation: freshnessPagedExplanation(explanations) },
        tokensObserved: spent,
        spent,
      };
  }
  throw new Error("a freshness finding has no request to ask");
}
