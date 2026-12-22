// ADR-0883: judges one assignment against the owner's words its author had received. The first call
// answers; a narrower answer counts only when it quotes an owner message that was read and a fresh
// session, shown that message alone, says the same. The caller supplies the provider call.
import {
  assignmentScopeCheckInstruction,
  assignmentScopeCheckRequest,
  assignmentScopeInstruction,
  assignmentScopeRequest,
  assignmentScopeSource,
  parseAssignmentScope,
  parseAssignmentScopeCheck,
  type AssignmentScopeSubject,
} from "@lervo/repository-knowledge";

import type { AssignmentScopeOutcome } from "./assignment-scope-record.js";
import type { OwnerWordsReading } from "./instruction-capture-owner-turn.js";
import type { OwnerRuleTurnAsk } from "./owner-rule-turn-judge.js";

const unchecked = (
  reason: Extract<AssignmentScopeOutcome, { result: "unchecked" }>["reason"],
): AssignmentScopeOutcome => ({ result: "unchecked", reason });

/**
 * What the owner's words say of one assignment. A call that fails, an answer outside its contract,
 * or a quote found in no message read leaves it unchecked. So does every answer but a confirmed
 * narrower one when the judge was not given all the owner's words, whether they could not be read or
 * a bound left them out: they may ask for what it leaves out.
 */
export async function judgeAssignmentScope(input: {
  assignment: AssignmentScopeSubject["assignment"];
  otherAssignments: readonly string[];
  words: OwnerWordsReading;
  ask: OwnerRuleTurnAsk;
}): Promise<AssignmentScopeOutcome> {
  const { assignment, otherAssignments, words, ask } = input;
  const whole =
    words.unreadable === 0 &&
    words.unaddressed === 0 &&
    words.beyondBound === 0 &&
    words.turns.every(({ cut }) => cut === 0);
  const unlessPartial = (result: "covers" | "unrelated" | "not_confirmed") =>
    whole ? { result } : unchecked("owner_words_incomplete");
  const ownerWords = words.turns
    .map(({ saidAt, words: text }) => ({ at: saidAt, text }))
    .toReversed();
  // With no owner words there is nothing to be narrower than, so no call is made.
  if (ownerWords.length === 0) return unlessPartial("unrelated");
  const subject = { ownerWords, assignment, otherAssignments };
  const answered = await ask({
    stage: "judge",
    systemPrompt: assignmentScopeInstruction,
    request: assignmentScopeRequest(subject),
  });
  if (answered.status !== "answered") return unchecked(answered.reason);
  try {
    const answer = parseAssignmentScope(answered.value);
    if (answer.verdict !== "narrower") return unlessPartial(answer.verdict);
    const source = assignmentScopeSource(ownerWords, answer.quote);
    if (source === null) return unchecked("quote_not_found");
    const checked = await ask({
      stage: "check",
      systemPrompt: assignmentScopeCheckInstruction,
      request: assignmentScopeCheckRequest({ subject, source, leftOut: answer.leftOut }),
    });
    if (checked.status !== "answered") return unchecked(checked.reason);
    return parseAssignmentScopeCheck(checked.value) === "narrower"
      ? {
          result: "narrower",
          quote: answer.quote,
          leftOut: answer.leftOut,
          saidAt: source.at,
        }
      : unlessPartial("not_confirmed");
  } catch {
    return unchecked("response_invalid");
  }
}
