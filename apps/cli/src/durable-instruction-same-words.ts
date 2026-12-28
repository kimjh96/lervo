// Intake's look for a rule from the same owner message that already states the submitted one
// (ADR-0979). The background reads the same message, so either can store the rule first, and a look
// just before the rule is stored judges what came since the last one.
import { SAME_WORDS_UNCHECKED } from "@lervo/repository-knowledge";
import {
  clearHeldOwnerRule,
  readStoreInstructionPlanning,
  settleSameWordsRule,
  type PlannedInstruction,
  type ProposedOwnerRule,
  type SameWordsSettlement,
} from "@lervo/repository-knowledge-runtime";

import {
  checkIntakeHeldReplacements,
  type IntakeHeldCheck,
} from "./durable-instruction-held-check.js";
import type { DurableInstructionIntakeInput } from "./durable-instruction-intake-attempt.js";
import {
  ALREADY_STATED_FROM_SAME_WORDS,
  EMPTY_INTAKE_RESULT,
  queueForBackground,
  type DurableInstructionIntakeResult,
} from "./durable-instruction-intake-outcomes.js";

type Settled = { result: DurableInstructionIntakeResult };
type SameWordsLook = (
  planned: PlannedInstruction,
) => Promise<Settled | { planned: PlannedInstruction }>;

/** Names the rule that states it. No check is kept there: the check judged this text, not that one. */
async function settleStatedRule(
  input: DurableInstructionIntakeInput,
  proposed: ProposedOwnerRule,
  { plan }: PlannedInstruction,
  stated: Extract<SameWordsSettlement, { status: "stated" }>,
): Promise<Settled> {
  await clearHeldOwnerRule(input.repositoryRoot, proposed);
  return {
    result: {
      ...EMPTY_INTAKE_RESULT,
      status: stated.waiting ? "stored" : "current",
      reasonIds: [...plan.reasonIds, ALREADY_STATED_FROM_SAME_WORDS],
      ruleId: stated.ruleId,
      targetPath: stated.path,
    },
  };
}

/**
 * Looks at the rules from the same words that no earlier look of this intake judged. A correction
 * comes from the very words of the rule it replaces, so it is never compared (ADR-0938).
 */
export function intakeSameWordsLook(
  input: DurableInstructionIntakeInput,
  rule: {
    proposed: ProposedOwnerRule;
    replan: (instruction: PlannedInstruction["instruction"]) => Promise<PlannedInstruction["plan"]>;
  },
): SameWordsLook {
  const seen = new Set<string>();
  const ask = input.services.askKnowledgeRuleScope?.(input.provider);
  return async (planned) => {
    if (input.owner.corrects !== undefined) return { planned };
    const settled = await settleSameWordsRule({
      ...planned,
      repositoryRoot: input.repositoryRoot,
      turns: input.owner.turns,
      replan: rule.replan,
      seen,
      ask: ask ?? (async () => ({ status: "failed" })),
    });
    if (settled.status === "stated")
      return settleStatedRule(input, rule.proposed, planned, settled);
    // The background queue repeats a check that could not finish.
    if (settled.status !== "clear")
      return {
        result: await queueForBackground({
          ...input,
          proposed: rule.proposed,
          reasonIds: [...planned.plan.reasonIds, SAME_WORDS_UNCHECKED],
        }),
      };
    return { planned: { instruction: settled.instruction, plan: settled.plan } };
  };
}

/**
 * Judges each rule the plan holds (ADR-0782), then looks again: the calls take time, and another
 * writer can store a rule from the same words meanwhile. Ends once a look changed no plan.
 */
export async function checkHeldUntilSettled(
  input: DurableInstructionIntakeInput,
  first: PlannedInstruction,
  look: SameWordsLook,
): Promise<Settled | { planned: PlannedInstruction; held: IntakeHeldCheck }> {
  let planned = first;
  const restates = input.owner.corrects?.path;
  for (;;) {
    const { plan } = planned;
    const held = await checkIntakeHeldReplacements({
      provider: input.provider,
      plan,
      store: await readStoreInstructionPlanning(input.repositoryRoot),
      ...(restates === undefined ? {} : { restates }),
      ask: input.services.askKnowledgeRuleScope,
    });
    const looked = await look(planned);
    if ("result" in looked) return looked;
    if (looked.planned.plan === plan) return { planned, held };
    planned = looked.planned;
  }
}
