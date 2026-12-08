// Intake's conflict check of the rules a statement holds (rule lifecycle, "The later statement"):
// a rule the classifier listed as replaced, which the owner's words could not name by ID, is judged
// with the statement before the candidate is stored, so a verified contradiction supersedes it in
// the statement's own version (pli_36da0b0b). Only the store route carries the decisions.
import type {
  DurableInstructionCheckedSupersede,
  DurableInstructionPlan,
} from "@lervo/repository-knowledge";
import {
  checkHeldReplacements,
  generatedRuleIdOf,
  type HeldReplacementKeptReason,
} from "@lervo/repository-knowledge-runtime";

import type { AskKnowledgeRuleScope } from "./knowledge-rule-scope-ask.js";

/**
 * Why a held rule stays beside the stored rule: the check's reason, `check_deferred` or
 * `check_not_run` when no check could run here, or `rule_changed` when the check found it
 * superseded but its text changed before the apply, so the store left it in force.
 */
export interface HeldReplacementKept {
  ruleId: string;
  reason: HeldReplacementKeptReason | "check_deferred" | "check_not_run" | "rule_changed";
}

export interface IntakeHeldCheck {
  supersedes: DurableInstructionCheckedSupersede[];
  kept: HeldReplacementKept[];
}

const NO_HELD: IntakeHeldCheck = { supersedes: [], kept: [] };

export async function checkIntakeHeldReplacements(input: {
  provider: "codex" | "claude";
  plan: DurableInstructionPlan;
  readRule: ((path: string) => Promise<string | null>) | null;
  ask: AskKnowledgeRuleScope | undefined;
}): Promise<IntakeHeldCheck> {
  const { plan } = input;
  if (plan.heldReplacementPaths.length === 0) return NO_HELD;
  const operation = plan.operations[0];
  const text =
    operation !== undefined && "content" in operation && typeof operation.content === "string"
      ? operation.content
      : null;
  const notRun = (reason: HeldReplacementKept["reason"]): IntakeHeldCheck => ({
    supersedes: [],
    kept: plan.heldReplacementPaths.flatMap((path) => {
      const ruleId = generatedRuleIdOf(path);
      return ruleId === undefined ? [] : [{ ruleId, reason }];
    }),
  });
  if (input.readRule === null || input.ask === undefined || plan.ruleId === null || text === null)
    return notRun("check_not_run");
  const checked = await checkHeldReplacements({
    newer: { ruleId: plan.ruleId, text },
    heldPaths: plan.heldReplacementPaths,
    readRule: input.readRule,
    ask: input.ask(input.provider),
  });
  if (checked.status === "deferred") return notRun("check_deferred");
  return { supersedes: checked.supersedes, kept: checked.kept };
}

/** The reasons of the rules the apply still holds; a rule with none was changed under the check. */
export function heldAfterApply(
  kept: readonly HeldReplacementKept[],
  heldPaths: readonly string[],
): HeldReplacementKept[] {
  const reasons = new Map(kept.map((entry) => [entry.ruleId, entry.reason]));
  return heldPaths.flatMap((path) => {
    const ruleId = generatedRuleIdOf(path);
    return ruleId === undefined ? [] : [{ ruleId, reason: reasons.get(ruleId) ?? "rule_changed" }];
  });
}
