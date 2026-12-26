// The intake outcome of a rule that is in force word for word (ADR-0938): nothing is stored, so only
// when the owner said it again, and how the check judged it, are kept.
import {
  clearHeldOwnerRule,
  keepRestatedOwnerWords,
  ruleSourceCheck,
  type PlannedInstruction,
  type ProposedOwnerRule,
} from "@lervo/repository-knowledge-runtime";

import { heldAfterApply } from "./durable-instruction-held-check.js";
import type {
  DurableInstructionIntakeInput,
  IntakeAttemptContext,
} from "./durable-instruction-intake-attempt.js";
import type { DurableInstructionIntakeResult } from "./durable-instruction-intake-outcomes.js";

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
