// ADR-0936: stating a rule in force again from the owner's words kept beside it, because its text
// misstates them. The words are not new, so nothing but that rule is replaced, and a correction
// that would not end the rule's old text is refused with its reason.
import type {
  DurableInstructionPlan,
  GroundedDurableInstruction,
} from "@lervo/repository-knowledge";
import type { CorrectedRule } from "@lervo/repository-knowledge-runtime";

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
  | "restated_rule_not_replaced";

export function correctionStop(
  plan: Pick<DurableInstructionPlan, "ruleId" | "replacedPaths" | "operations">,
  corrected: CorrectedRule,
): CorrectionStop | null {
  if (plan.ruleId === corrected.ruleId) return "restatement_unchanged";
  if (plan.operations[0]?.action !== "create") return "restates_another_rule";
  return plan.replacedPaths.includes(corrected.path) ? null : "restated_rule_not_replaced";
}

const NEXT_STEPS: Readonly<Record<string, string>> = {
  corrected_rule_not_in_force:
    "The rule named in corrects is not in force. lervo knowledge rules lists the rules that are.",
  correction_not_queued:
    "Lervo could not finish the check, and a correction is never retried in the background. The rule it names stays in force as it is; submit the correction again.",
  restatement_unchanged:
    "The words kept beside the rule gave the same rule again, so it stays in force as it is.",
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
