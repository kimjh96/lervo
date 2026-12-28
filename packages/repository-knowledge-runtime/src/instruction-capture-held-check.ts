// The capture cycle's conflict check of the rules a captured statement holds (ADR-0782), so the
// statement settles with the decision on each held rule. A statement makes at most
// `MAXIMUM_RULES_CHECKED` calls, the rules it brings back into view included (ADR-1063).
import type { DurableInstructionPlan } from "@lervo/repository-knowledge";

import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import { capturedRuleAsk } from "./instruction-capture-rule-ask.js";
import { type StoreInstructionPlanning } from "./instruction-store-planning.js";
import {
  checkHeldReplacements,
  heldReplacementPathsToCheck,
  type HeldReplacementCheck,
} from "./knowledge-rule-conflict-check.js";

export const KNOWLEDGE_RULE_CONFLICT_STAGE = "owner_rule_conflict_check";

export type CapturedHeldCheck =
  | (Extract<HeldReplacementCheck, { status: "checked" }> & { tokens: number })
  | { status: "deferred"; reason: string };

/**
 * The decision on each rule `plan` holds, or `null` when there is none to make: the plan holds no
 * rule and ends none that had replaced a part of another, stores no rule text, or the repository's
 * rules are not in the store, which alone carries the decision.
 */
export async function checkCapturedHeldReplacements(input: {
  context: InstructionCaptureContext;
  captureId: string;
  plan: DurableInstructionPlan;
  store: StoreInstructionPlanning | null;
  /** The rule this statement says again: what it had replaced in part passes on unjudged. */
  restates?: string;
  sourceRevision: string;
}): Promise<CapturedHeldCheck | null> {
  const { plan, store } = input;
  const operation = plan.operations[0];
  if (
    store === null ||
    plan.ruleId === null ||
    operation === undefined ||
    !("content" in operation) ||
    typeof operation.content !== "string"
  )
    return null;
  const subjects = {
    heldPaths: plan.heldReplacementPaths,
    endingPaths: plan.replacedPaths.filter((path) => path !== input.restates),
    store,
  };
  if (heldReplacementPathsToCheck(subjects).length === 0) return null;
  const asked = capturedRuleAsk(input, {
    keyLabel: "conflict",
    runPrefix: "ruleconflict",
    turnEventPrefix: "kcfl",
    stage: KNOWLEDGE_RULE_CONFLICT_STAGE,
  });
  const checked = await checkHeldReplacements({
    newer: { ruleId: plan.ruleId, text: operation.content },
    subjects,
    ask: asked.ask,
  });
  if (checked.status === "deferred") return { status: "deferred", reason: asked.deferredReason() };
  return { ...checked, tokens: asked.tokens() };
}
