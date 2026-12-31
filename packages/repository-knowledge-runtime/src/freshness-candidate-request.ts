// A finding's generation requests: whether a built request is sent (ADR-0751, ADR-0754) and the
// governed provider calls over its pages, with what they spent.
import {
  documentFreshnessResponseContract,
  sha256,
  stableId,
  type DocumentFreshnessCandidateV1,
  type DocumentFreshnessDependencyWitness,
  type DocumentFreshnessPolicy,
} from "@lervo/repository-knowledge";

import {
  freshnessDependencyDrift,
  type FreshnessDependencyCapture,
} from "./freshness-dependencies.js";
import {
  freshnessBundleBytes,
  type FreshnessEvidenceBundleV1,
} from "./freshness-evidence-bundle.js";
import type { FreshnessEvidenceGap } from "./freshness-evidence-gap.js";
import {
  freshnessCallAbandoned,
  generateFreshnessProposal,
  type FreshnessGenerationContext,
} from "./freshness-generation.js";
import { freshnessPagedExplanation } from "./freshness-request-pages.js";
import type { RecordFreshnessSpend } from "./freshness-spend-record.js";
import { freshnessQuestionRequests } from "./freshness-turns.js";

/**
 * ADR-0751: a request no call is made for. `freshness_request_over_budget`: the request, with its
 * document windowed and its evidence shrunk, is still estimated over the candidate's budget.
 * `freshness_evidence_truncated`: the evidence was cut to fit, and the finding has no missing
 * reference, so the call could answer `no_change_needed`, which truncated evidence never settles.
 * ADR-1164: `freshness_question_over_turns`: the question needs more requests than its document's
 * turns pay (`freshnessQuestionRequests`); one about fewer reasons is asked in its place.
 */
const FRESHNESS_REQUEST_DEFERRALS = [
  "freshness_request_over_budget",
  "freshness_evidence_truncated",
  "freshness_question_over_turns",
] as const;
export type FreshnessRequestDeferral = (typeof FRESHNESS_REQUEST_DEFERRALS)[number];

/** Whether `reason` says that whole evidence was read and its request was not sent. */
export const isFreshnessRequestDeferral = (reason: string): reason is FreshnessRequestDeferral =>
  FRESHNESS_REQUEST_DEFERRALS.some((deferral) => deferral === reason);

export type FreshnessFindingOutcome =
  /**
   * The provider took no further call. ADR-0972: `carried` holds the pages answered so far, and
   * `tokensObserved` is what today's pages and an abandoned call spent.
   */
  | {
      status: "deferred";
      reason: string;
      carried?: FreshnessPageAnswers;
      tokensObserved?: number;
    }
  | {
      status: "evidence_deferred";
      reason:
        | "freshness_evidence_unavailable"
        | "freshness_evidence_incomplete"
        | FreshnessRequestDeferral;
      receiptHash: string;
      nextCursor: string | null;
      /** ADR-1070, ADR-1134: what could not be observed, and what nothing tells of. */
      gaps?: FreshnessEvidenceGap[];
    }
  | { status: "candidate"; candidate: DocumentFreshnessCandidateV1; tokensObserved: number }
  /**
   * ADR-0754: today's budget has left this finding less than one page. ADR-0791: `carried` holds
   * the pages answered so far, today's included, when the rest wait for a later day; `tokensObserved`
   * is what today's pages spent.
   */
  | { status: "skipped_for_budget"; carried?: FreshnessPageAnswers; tokensObserved?: number };

/**
 * ADR-0791: the no-change answers a finding's pages gave over earlier cycles, for one bundle.
 * ADR-0972: the bundle and each page are named by the hash of what they ask (`askedHash`).
 * `tokensObserved` is what those pages spent, so the candidate is charged for every page however
 * many cycles asked them.
 */
export interface FreshnessPageAnswers {
  bundleHash: string;
  answers: Array<{ requestHash: string; explanation: string }>;
  tokensObserved: number;
}

/**
 * ADR-0972: names a request by what it asks. The dependency witness is never sent to the provider
 * and moves with files the document only links, so it does not make the same question a new one;
 * the candidate still carries the current witness, and `admitRequest` checks it before every call.
 */
function askedHash(bundle: FreshnessEvidenceBundleV1): string {
  const { dependencyWitness: _unsent, ...asked } = bundle;
  return sha256(freshnessBundleBytes(asked));
}

interface FreshnessRequestSize {
  /** The estimate of the largest request. */
  estimatedTokens: number;
  /** How many requests the question is asked over. */
  requests: number;
  /** How many reasons of the document's suspicions it asks about together. */
  reasons: number;
}

/** Why a built request is not sent (ADR-0751), or null when every answer it may get can settle. */
function freshnessRequestDeferral(
  bundle: FreshnessEvidenceBundleV1,
  { estimatedTokens, requests, reasons }: FreshnessRequestSize,
  policy: DocumentFreshnessPolicy,
): FreshnessRequestDeferral | null {
  if (estimatedTokens > policy.maximumTokensPerCandidate) return "freshness_request_over_budget";
  if (bundle.evidenceTruncated && bundle.unresolvedReferences.length === 0)
    return "freshness_evidence_truncated";
  if (requests > freshnessQuestionRequests(policy, reasons)) return "freshness_question_over_turns";
  return null;
}

/**
 * The deferral of a stored bundle no call is made for, or the dependency witness to send it with:
 * no call is made when its evidence is not ready, its dependencies are not witnessed as current,
 * no answer to it could settle. A finding today's budget cannot pay one request for is skipped
 * until a later cycle; pages beyond what it pays wait for a later day (ADR-0791).
 */
export async function admitRequest(
  input: {
    root: string;
    bundle: FreshnessEvidenceBundleV1;
    dependencies: FreshnessDependencyCapture;
    receiptHash: string;
    policy: DocumentFreshnessPolicy;
    tokensAvailable: number;
  } & FreshnessRequestSize,
): Promise<
  { withheld: FreshnessFindingOutcome } | { dependencyWitness: DocumentFreshnessDependencyWitness }
> {
  const { bundle, dependencies, receiptHash, policy } = input;
  const withheld = (
    reason: Extract<FreshnessFindingOutcome, { status: "evidence_deferred" }>["reason"],
    nextCursor: string | null = null,
    gaps: FreshnessEvidenceGap[] = [],
  ) => ({
    withheld: {
      status: "evidence_deferred",
      reason,
      receiptHash,
      nextCursor,
      ...(gaps.length === 0 ? {} : { gaps }),
    } as const,
  });
  if (bundle.coverage.status !== "ready")
    return withheld(
      bundle.coverage.status === "unavailable"
        ? "freshness_evidence_unavailable"
        : "freshness_evidence_incomplete",
      bundle.coverage.nextCursor,
      [
        ...(bundle.coverage.gaps ?? []),
        // Which paths they are tells which of several joined suspicions to leave out (ADR-1134).
        ...(bundle.withoutEvidence?.paths ?? []).map((path) => ({
          reason: "changed_path_without_evidence" as const,
          path,
        })),
      ],
    );
  if (dependencies.witness === null)
    return withheld("freshness_evidence_unavailable", null, [dependencies.gap]);
  const drift = await freshnessDependencyDrift(input.root, dependencies.witness);
  if (drift.length > 0) return withheld("freshness_evidence_unavailable", null, drift);
  const unsent = freshnessRequestDeferral(bundle, input, policy);
  if (unsent !== null) return withheld(unsent);
  // ADR-0791: pages today cannot pay wait for a later day, so one page is all a call needs today.
  if (policy.maximumTokensPerCandidate > input.tokensAvailable)
    return { withheld: { status: "skipped_for_budget" } };
  return { dependencyWitness: dependencies.witness };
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
    prompt: input.bundle.instructions,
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
 * ADR-0791: a page `carried` answered in an earlier cycle is not asked again, and before a page
 * `tokensAvailable` cannot pay one request for, the answers so far are carried to a later day.
 * ADR-0972: they are carried to the next cycle too when the provider defers a page's call.
 * ADR-1025: `recordSpend` stores each answer with its tokens before the next call.
 */
export async function proposeOverPages(input: {
  context: FreshnessGenerationContext;
  findingDigest: string;
  attempt: number;
  bundle: FreshnessEvidenceBundleV1;
  bundleHash: string;
  pages: FreshnessEvidenceBundleV1[];
  maximumTokens: number;
  carried?: FreshnessPageAnswers;
  tokensAvailable?: number;
  recordSpend?: RecordFreshnessSpend;
}) {
  const { context, findingDigest, attempt, pages } = input;
  const askedBundleHash = askedHash(input.bundle);
  // The digest is fixed at the suspicion's head and the bundle reads HEAD, so an unrecorded commit
  // can change the bundle under the same digest: only answers about these bytes are reused.
  const earlier = input.carried?.bundleHash === askedBundleHash ? input.carried : undefined;
  const answered = new Map(earlier?.answers.map((item) => [item.requestHash, item.explanation]));
  const answers: FreshnessPageAnswers["answers"] = [];
  const explanations: string[] = [];
  let spent = 0;
  const answersSoFar = (): FreshnessPageAnswers => {
    const kept = new Set(answers.map((item) => item.requestHash));
    return {
      bundleHash: askedBundleHash,
      answers: [
        ...answers,
        ...(earlier?.answers ?? []).filter((item) => !kept.has(item.requestHash)),
      ],
      tokensObserved: (earlier?.tokensObserved ?? 0) + spent,
    };
  };
  for (const page of pages) {
    const askedPageHash = askedHash(page);
    const prior = answered.get(askedPageHash);
    // The last page is always asked, so the answer over every page has a proposal to carry it.
    if (prior !== undefined && page !== pages.at(-1)) {
      answers.push({ requestHash: askedPageHash, explanation: prior });
      explanations.push(prior);
      continue;
    }
    if (spent + input.maximumTokens > (input.tokensAvailable ?? Number.POSITIVE_INFINITY))
      return { carried: answersSoFar(), spent };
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
        deferred: {
          ...proposed.deferred,
          ...(answers.length > 0 ? { carried: answersSoFar() } : {}),
          ...(charged > 0 ? { tokensObserved: charged } : {}),
        },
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
    ) {
      await input.recordSpend?.(proposed.tokensObserved);
      return {
        request: page,
        requestHash,
        generationId,
        proposal,
        tokensObserved: proposed.tokensObserved,
        spent,
      };
    }
    explanations.push(proposal.explanation);
    answers.push({ requestHash: askedPageHash, explanation: proposal.explanation });
    await input.recordSpend?.(proposed.tokensObserved, answersSoFar());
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
        // ADR-0791: the candidate is charged for the pages earlier days asked too.
        tokensObserved: (earlier?.tokensObserved ?? 0) + spent,
        spent,
      };
  }
  throw new Error("a freshness finding has no request to ask");
}
