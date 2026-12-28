// The rule review's provider calls (rule lifecycle, "The rule review"), governed like every other
// resident call: by the delegation, the host admission, and the budget.
import { knowledgeCaptureId } from "@lervo/repository-knowledge";

import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import type { KnowledgeRuleScopeAsk } from "./knowledge-rule-scope-derive.js";

export const KNOWLEDGE_RULE_REVIEW_STAGE = "owner_rule_review";
/** Starts the IDs of the review's provider runs and of their turn events. */
const RUN_PREFIX = "rulereview";
const TURN_EVENT_PREFIX = "krrv";

/** Asks one question of the review; the request itself names the call. */
export function governedKnowledgeRuleReviewAsk(
  context: InstructionCaptureContext,
  head: string,
): KnowledgeRuleScopeAsk {
  return async ({ systemPrompt, request }) => {
    const call = await runGovernedCaptureCall({
      context,
      call: {
        captureId: knowledgeCaptureId([KNOWLEDGE_RULE_REVIEW_STAGE, request]),
        runPrefix: RUN_PREFIX,
        turnEventPrefix: TURN_EVENT_PREFIX,
        stage: KNOWLEDGE_RULE_REVIEW_STAGE,
        // The CLI's default model left rules that contradict each other out of the survey (ADR-1068).
        tier: "strong",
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
