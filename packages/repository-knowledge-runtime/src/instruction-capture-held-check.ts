// The capture cycle's conflict check of the rules a captured statement holds (ADR-0782). Each call
// is governed as the statement's cross-check is (ADR-0755): admitted in the cycle that assessed
// the turn, outside the share, so the statement settles with the decision on each held rule. A
// statement holds at most 16 rules (the classifier's `replaces` bound), so it makes at most 16.
import { canonicalJson, sha256, type DurableInstructionPlan } from "@lervo/repository-knowledge";

import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import {
  checkHeldReplacements,
  type HeldReplacementCheck,
} from "./knowledge-rule-conflict-check.js";
import type { KnowledgeRuleScopeAsk } from "./knowledge-rule-scope-derive.js";

export const KNOWLEDGE_RULE_CONFLICT_STAGE = "owner_rule_conflict_check";

export type CapturedHeldCheck =
  | (Extract<HeldReplacementCheck, { status: "checked" }> & { tokens: number })
  | { status: "deferred"; reason: string };

/**
 * The decision on each rule `plan` holds, or `null` when there is none to make: the plan holds no
 * rule, stores no rule text, or the repository's rules are not in the store, which alone carries
 * the decision.
 */
export async function checkCapturedHeldReplacements(input: {
  context: InstructionCaptureContext;
  captureId: string;
  plan: DurableInstructionPlan;
  readRule: ((path: string) => Promise<string | null>) | null;
  sourceRevision: string;
}): Promise<CapturedHeldCheck | null> {
  const { plan, readRule } = input;
  const operation = plan.operations[0];
  if (
    readRule === null ||
    plan.ruleId === null ||
    plan.heldReplacementPaths.length === 0 ||
    operation === undefined ||
    !("content" in operation) ||
    typeof operation.content !== "string"
  )
    return null;
  let tokens = 0;
  let deferredReason = "knowledge_capacity_unavailable";
  const ask: KnowledgeRuleScopeAsk = async ({ systemPrompt, request }) => {
    // One call per pair: the request holds both texts, so its digest names the pair.
    const key = sha256(canonicalJson([input.captureId, request, "conflict"]));
    const call = await runGovernedCaptureCall({
      context: input.context,
      call: {
        captureId: `kcap_${key.slice(7, 31)}`,
        runPrefix: "ruleconflict",
        turnEventPrefix: "kcfl",
        stage: KNOWLEDGE_RULE_CONFLICT_STAGE,
        purpose: "owner_rule_cross_check",
      },
      systemPrompt,
      catalogEntries: [],
      sourceRevision: input.sourceRevision,
      request: async () => request,
    });
    if (call.status === "assessed") {
      tokens += call.usage?.totalTokens ?? 0;
      return { status: "answered", value: call.value };
    }
    if (call.status === "deferred") {
      deferredReason = call.reason;
      return { status: "deferred" };
    }
    return { status: "failed" };
  };
  const checked = await checkHeldReplacements({
    newer: { ruleId: plan.ruleId, text: operation.content },
    heldPaths: plan.heldReplacementPaths,
    readRule,
    ask,
  });
  if (checked.status === "deferred") return { status: "deferred", reason: deferredReason };
  return { ...checked, tokens };
}
