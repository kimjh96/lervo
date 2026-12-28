// The rule review's provider calls (rule lifecycle, "The rule review"), governed like every other
// resident call: by the delegation, the host admission, and the budget.
import { canonicalJson, sha256 } from "@lervo/repository-knowledge";

import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import type { KnowledgeRuleScopeAsk } from "./knowledge-rule-scope-derive.js";

export const KNOWLEDGE_RULE_REVIEW_STAGE = "owner_rule_review";

/** Asks one question of the review; the request itself names the call. */
export function governedKnowledgeRuleReviewAsk(
  context: InstructionCaptureContext,
  head: string,
): KnowledgeRuleScopeAsk {
  return async ({ systemPrompt, request }) => {
    const key = sha256(canonicalJson([KNOWLEDGE_RULE_REVIEW_STAGE, request]));
    const call = await runGovernedCaptureCall({
      context,
      call: {
        captureId: `kcap_${key.slice(7, 31)}`,
        runPrefix: "rulereview",
        turnEventPrefix: "krrv",
        stage: KNOWLEDGE_RULE_REVIEW_STAGE,
      },
      systemPrompt,
      catalogEntries: [],
      sourceRevision: head,
      request: async () => request,
    });
    if (call.status === "assessed") return { status: "answered", value: call.value };
    return { status: call.status === "deferred" ? "deferred" : "failed" };
  };
}
