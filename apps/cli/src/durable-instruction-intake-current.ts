// The intake outcome of a rule that is in force word for word (ADR-0938): nothing is stored, so only
// when the owner said it again, and how the check judged it, are kept.
import {
  clearHeldOwnerRule,
  keepRestatedOwnerWords,
  ruleSourceCheck,
  saysRuleAnew,
  SENTENCES_OVER_SINCE,
  wakeRuleAsItStands,
  type PlannedInstruction,
  type ProposedOwnerRule,
} from "@lervo/repository-knowledge-runtime";

import type { DurableInstructionPlan } from "@lervo/repository-knowledge";

import { heldAfterApply } from "./durable-instruction-held-check.js";
import type {
  DurableInstructionIntakeInput,
  IntakeAttemptContext,
} from "./durable-instruction-intake-attempt.js";
import type { DurableInstructionIntakeResult } from "./durable-instruction-intake-outcomes.js";

/**
 * Whether the plan's rule stays as it is: in force word for word, or with sentences that are over
 * and words that bring none of them back: older ones, or ones its source already holds.
 */
export async function ruleStaysAsItIs(
  input: DurableInstructionIntakeInput,
  plan: Pick<DurableInstructionPlan, "status" | "ruleId" | "targetPath" | "reasonIds">,
  store: IntakeAttemptContext["store"],
): Promise<boolean> {
  if (plan.status === "current") return true;
  const { corrects, turns } = input.owner;
  if (corrects !== undefined || plan.ruleId === null || plan.targetPath === null) return false;
  if (plan.reasonIds.includes(SENTENCES_OVER_SINCE)) return true;
  return (
    (store?.partsOver(plan.targetPath) ?? null) !== null &&
    !(await saysRuleAnew(input.repositoryRoot, plan.ruleId, turns))
  );
}

export async function settleCurrentRule(
  input: DurableInstructionIntakeInput,
  rule: PlannedInstruction & {
    proposed: ProposedOwnerRule;
    verdict: Parameters<typeof ruleSourceCheck>[1];
    store: IntakeAttemptContext["store"];
    stored: DurableInstructionIntakeResult;
  },
): Promise<DurableInstructionIntakeResult> {
  const { instruction, plan, store } = rule;
  // A dormant rule the words state is in force again, without the sentences that are over.
  if (plan.ruleId !== null && plan.reasonIds.includes(SENTENCES_OVER_SINCE))
    await wakeRuleAsItStands(input.repositoryRoot, plan.ruleId, input.now);
  // ADR-0938: the owner said it again, and later words win by when they were said.
  if (plan.ruleId !== null)
    await keepRestatedOwnerWords(input.repositoryRoot, {
      ruleId: plan.ruleId,
      statement: instruction.statement ?? "",
      exceptions: instruction.exceptions,
      turns: input.owner.turns,
      quotes: input.owner.quotes,
      check: ruleSourceCheck("stated_again", rule.verdict, input.now),
      now: input.now,
    });
  await clearHeldOwnerRule(input.repositoryRoot, rule.proposed);
  // A rule already current runs no check: each held rule takes the reason the store recorded
  // when this text was stated (ADR-0782), else `check_not_run`.
  const recorded = (plan.ruleId === null ? undefined : store?.heldKept.get(plan.ruleId)) ?? [];
  return {
    ...rule.stored,
    status: "current",
    heldReplacementKept: heldAfterApply(recorded, {
      heldReplacementPaths: plan.heldReplacementPaths,
    }),
  };
}
