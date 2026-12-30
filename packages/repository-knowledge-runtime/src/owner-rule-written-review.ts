// ADR-1020: decides an answered written break with one call that did not write the text. Code holds
// the decision to the exact words of the rule, of a document given with it, or of another rule the
// agent named: one that rests on other words decides nothing.
import {
  ownerRuleWrittenAnswerInstruction,
  ownerRuleWrittenAnswerRequest,
  parseOwnerRuleWrittenAnswer,
  type OwnerRuleWrittenAnswerSubject,
  type OwnerRuleWrittenVerdict,
} from "@lervo/repository-knowledge";

import type { OwnerRuleTurnAsk } from "./owner-rule-turn-judge.js";

/** A decision of an answered break, and why. */
export interface WrittenReviewDecision {
  verdict: OwnerRuleWrittenVerdict;
  reason: string;
}

const flat = (text: string) => text.replace(/\s+/gu, " ").trim();

/** Whether `words` stand in the rule, in a document it names, or in another rule the agent named. */
function rests(
  words: string,
  { rule, documents, otherRules }: OwnerRuleWrittenAnswerSubject,
): boolean {
  const said = flat(words);
  return (
    said !== "" &&
    [rule, ...documents.map(({ text }) => text), ...otherRules.map(({ text }) => text)].some(
      (text) => flat(text).includes(said),
    )
  );
}

/** The decision, or null when the call failed or answered outside its contract. */
export async function reviewWrittenAnswer(
  subject: OwnerRuleWrittenAnswerSubject,
  ask: OwnerRuleTurnAsk,
): Promise<WrittenReviewDecision | null> {
  const answer = await ask({
    stage: "check",
    systemPrompt: ownerRuleWrittenAnswerInstruction(subject),
    request: ownerRuleWrittenAnswerRequest(subject),
  });
  if (answer.status !== "answered") return null;
  try {
    const { verdict, reason, words } = parseOwnerRuleWrittenAnswer(answer.value);
    return { verdict: rests(words, subject) ? verdict : "cannot_tell", reason };
  } catch {
    return null;
  }
}
