import type { DocumentNormalizationCandidate } from "@lervo/repository-knowledge";

import {
  lastNormalizationGeneration,
  type NormalizationRejection,
} from "./normalization-rejection.js";
import { parsedReviewAnswer } from "./normalization-review-answer.js";
import type { NormalizationSemanticDecision } from "./normalization-review.js";
import {
  normalizationWordingContract,
  NORMALIZATION_WORDING_PROMPT,
  type WordingDifference,
} from "./normalization-wording-contract.js";
import { wordingReasons } from "./normalization-wording-reasons.js";
import { reviewKnowledgeJson } from "./provider-call.js";

export const NORMALIZATION_WORDING_TASK = "normalization_dropped_words";

const RETRY_PROMPT = `${NORMALIZATION_WORDING_PROMPT} The previous response did not match the response contract. Answer every passage exactly once by its reference.`;

/** What the proof of a review says about the reading of dropped words. */
export interface NormalizationWordingProof {
  /** Passages the reading was asked about. */
  passages: number;
  differences: number;
  /** Documents left out because their rewrite was the last one they may have. */
  lastGenerations: string[];
  usage: unknown;
}

function refused(
  decision: NormalizationSemanticDecision,
  differences: readonly WordingDifference[],
): NormalizationSemanticDecision {
  return {
    ...decision,
    decision: "reject",
    rationale: `The rewrite dropped words of its source in ${differences.length} place(s) and says what they said nowhere else.`,
    checks: { ...decision.checks, meaning: false },
    unitReviews: [],
    reasons: wordingReasons(differences),
  };
}

/**
 * ADR-1200: a second reading of every document the review approved. Code names the places where the
 * rewrite uses fewer of the source's words, and the reading says what each place no longer says. A
 * document with a difference is rejected with it and written again. The last rewrite a document may
 * have is not asked about, so this reading alone never parks one.
 */
export async function reviewNormalizationWording(input: {
  review: Omit<
    Parameters<typeof reviewKnowledgeJson>[0],
    "prompt" | "retry" | "task" | "schema" | "accept" | "untrustedSourceData"
  >;
  candidate: DocumentNormalizationCandidate;
  sources: ReadonlyMap<string, string>;
  rejections: ReadonlyMap<string, NormalizationRejection>;
  decisions: readonly NormalizationSemanticDecision[];
}): Promise<{ decisions: NormalizationSemanticDecision[]; proof: NormalizationWordingProof }> {
  const approved = new Set(
    input.decisions
      .filter((decision) => decision.decision === "approve")
      .map((decision) => decision.operationId),
  );
  const items = input.candidate.items.filter((item) => approved.has(item.operationId));
  const last = items.filter((item) =>
    lastNormalizationGeneration(input.rejections.get(item.sourcePath), item.sourceContentHash),
  );
  const contract = normalizationWordingContract(
    items.filter((item) => !last.includes(item)),
    input.sources,
  );
  const lastGenerations = last.map((item) => item.sourcePath);
  if (contract === null)
    return {
      decisions: [...input.decisions],
      proof: { passages: 0, differences: 0, lastGenerations, usage: null },
    };
  const review = {
    ...input.review,
    task: NORMALIZATION_WORDING_TASK,
    schema: contract.schema,
    accept: contract.parse,
    untrustedSourceData: contract.view,
  };
  const { observed, result } = await parsedReviewAnswer({
    review,
    // The turn's call went to the review this reading belongs to, so it runs outside the quantum.
    observed: await reviewKnowledgeJson({
      ...review,
      prompt: NORMALIZATION_WORDING_PROMPT,
      retry: true,
    }),
    retryPrompt: RETRY_PROMPT,
    parse: contract.parse,
  });
  return {
    decisions: input.decisions.map((decision) => {
      const own = result.filter((item) => item.operationId === decision.operationId);
      return own.length === 0 ? decision : refused(decision, own);
    }),
    proof: {
      passages: contract.passages,
      differences: result.length,
      lastGenerations,
      usage: observed.usage,
    },
  };
}
