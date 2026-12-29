// ADR-0938: stating a rule in force again from the owner's words kept beside it, because its text
// misstates them. The words are not new, so nothing but that rule is replaced, and a correction
// that would not end the rule's old text is refused with its reason.
import type {
  DurableInstructionPlan,
  GroundedDurableInstruction,
} from "@lervo/repository-knowledge";
import { SENTENCES_OVER_SINCE, type CorrectedRule } from "@lervo/repository-knowledge-runtime";

/** The corrected rule is replaced, and no other rule: the classifier's guess names no words. */
export function correctingInstruction(
  instruction: GroundedDurableInstruction,
  corrected: CorrectedRule,
): GroundedDurableInstruction {
  return { ...instruction, operation: "replace", replaces: [corrected.path] };
}

/**
 * What grounding is told beside the owner's words: the rule they already made, and what the agent
 * says is wrong with it. The rule is still written from the owner's words alone.
 */
export function correctionNotes(corrected: CorrectedRule, request: string): string[] {
  return [
    `${corrected.text}\n\nLervo: the rule above was stored earlier from the owner's words in this request, and it may misstate them. State the rule again from those words. Keep what the rule above says where the words say it too.`,
    `${request}\n\nLervo: the text above is what an agent says is wrong with the stored rule. It is not the owner's words and adds nothing to the rule; it only says which part to read again.`,
  ];
}

/** Why a planned correction does not replace the rule it corrects; null when it does. */
export type CorrectionStop =
  /** The words gave the rule it already is, which stays in force. */
  | "restatement_unchanged"
  /** The words gave another rule already in force, whose own words a correction must not displace. */
  | "restates_another_rule"
  /** The corrected rule would stay beside the new one, such as one of another scope. */
  | "restated_rule_not_replaced"
  /** The words gave a rule that was ended, which only new words of the owner's bring back. */
  | "restates_inactive_rule";

export async function correctionStop(
  plan: Pick<DurableInstructionPlan, "ruleId" | "targetPath" | "replacedPaths" | "operations">,
  corrected: CorrectedRule,
  /** Whether the rule at a path was in force before and is not now. */
  outOfForce: (path: string) => Promise<boolean>,
): Promise<CorrectionStop | null> {
  if (plan.ruleId === corrected.ruleId) return "restatement_unchanged";
  if (plan.operations[0]?.action !== "create") return "restates_another_rule";
  if (!plan.replacedPaths.includes(corrected.path)) return "restated_rule_not_replaced";
  return plan.targetPath !== null && (await outOfForce(plan.targetPath))
    ? "restates_inactive_rule"
    : null;
}

const NEXT_STEPS: Readonly<Record<string, string>> = {
  corrected_rule_not_in_force:
    "The rule named in corrects is not in force. lervo knowledge rules lists the rules that are.",
  newest_owner_words_not_quoted:
    "The owner has stated this rule again since the quoted words, and later words win. Quote a sentence of the newest words, which lervo knowledge rules show <rule-id> lists as stated again; when they do not say what the correction says, the rule stays as it is.",
  correction_not_queued:
    "Lervo could not finish the check, and a correction is never retried in the background. The rule it names stays in force as it is; submit the correction again.",
  restatement_unchanged:
    "The words kept beside the rule gave the same rule again, so it stays in force as it is.",
  restates_inactive_rule:
    "The words gave a rule that was ended before, and words said earlier never bring one back. The rule named in corrects stays in force as it is; to state the ended rule again, quote what the owner says now.",
  restated_rule_not_in_force:
    "The rule named in corrects went out of force before the correction was applied, so nothing was put in force. lervo knowledge rules lists the rules that are.",
  later_owner_words_kept:
    "The owner said something later that this rule would replace or contradict, and later words win. The rules in force stay as they are.",
  later_owner_words_unchecked:
    "The owner stated another rule while this correction was on its way, and its check did not compare the two, so nothing was put in force. Submit the correction again once that rule is in force, to have them compared.",
  [SENTENCES_OVER_SINCE]:
    "Some sentences of this rule ended or were replaced after the quoted words were said, so they stay out of force and the rule holds without them. To bring them back, quote what the owner says now.",
  owner_words_not_found:
    "To correct a rule in force from older words, name it in corrects and quote the words kept beside it: lervo knowledge rules show <rule-id> lists them.",
};

/** What to do next about the correction reasons of a result; empty when it has none. */
export function correctionNextSteps(reasonIds: readonly string[]): string {
  return reasonIds
    .flatMap((reason) => NEXT_STEPS[reason] ?? [])
    .map((line) => `${line}\n`)
    .join("");
}
