// The capture cycle's conflict check of the rules a captured statement holds (ADR-0782), so the
// statement settles with the decision on each held rule. A statement holds at most 16 rules (the
// classifier's `replaces` bound), so it makes at most 16 calls.
import type { DurableInstructionPlan } from "@lervo/repository-knowledge";

import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import { capturedRuleAsk } from "./instruction-capture-rule-ask.js";
import {
  checkHeldReplacements,
  type HeldReplacementCheck,
} from "./knowledge-rule-conflict-check.js";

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
  const asked = capturedRuleAsk(input, {
    keyLabel: "conflict",
    runPrefix: "ruleconflict",
    turnEventPrefix: "kcfl",
    stage: KNOWLEDGE_RULE_CONFLICT_STAGE,
  });
  const checked = await checkHeldReplacements({
    newer: { ruleId: plan.ruleId, text: operation.content },
    heldPaths: plan.heldReplacementPaths,
    readRule,
    ask: asked.ask,
  });
  if (checked.status === "deferred") return { status: "deferred", reason: asked.deferredReason() };
  return { ...checked, tokens: asked.tokens() };
}
