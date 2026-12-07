// ADR-0738, "The decision, in code": what a turn's judgment and its checks count. A violation
// counts only when the rule is one the judgment was given, its quote appears in the message or
// action it names, and the independent check agrees. Nothing here reads a word of the turn to
// decide; the quote is only looked up in the text it claims to come from.
import type {
  OwnerRuleTurnAnswer,
  OwnerRuleTurnEvidence,
  OwnerRuleTurnItemKind,
  OwnerRuleTurnSubject,
} from "./owner-rule-turn-judgment-contract.js";
import { turnPromiseItemAllowed } from "./turn-promise-requirement.js";

/**
 * One rule's result for a turn. `violated`: at least one violation was confirmed. `cleared`: the
 * judgment named violations, and none survived the code's checks and the independent check.
 * `unchecked`: the judgment left the rule unanswered, or a check that could clear or confirm one
 * of its violations did not finish, so the rule is neither kept nor violated.
 */
export type OwnerRuleTurnResult = "kept" | "violated" | "cleared" | "not_judgeable" | "unchecked";

/** A violation the judgment named that the code let through to the independent check. */
export interface OwnerRuleTurnSuspect {
  /** The rule's position among the rules the judgment was given. */
  rule: number;
  kind: OwnerRuleTurnItemKind;
  index: number;
  quote: string;
  /** The whole message or action the quote comes from, which the check reads alone. */
  text: string;
}

function itemText(
  evidence: Pick<OwnerRuleTurnEvidence, "messages" | "actions">,
  kind: OwnerRuleTurnItemKind,
  index: number,
): string | undefined {
  return (kind === "message" ? evidence.messages : evidence.actions)[index];
}

/**
 * The violations worth a check: of a rule the judgment was given, naming a message or action the
 * turn has, whose quote appears in it whole. A promise without a record counts only in the last
 * message (ADR-0747). Every other named violation counts as none.
 */
export function ownerRuleTurnSuspects(input: {
  rules: readonly OwnerRuleTurnSubject[];
  evidence: Pick<OwnerRuleTurnEvidence, "messages" | "actions">;
  answers: readonly OwnerRuleTurnAnswer[];
}): OwnerRuleTurnSuspect[] {
  const suspects: OwnerRuleTurnSuspect[] = [];
  for (const answer of input.answers) {
    if (answer.outcome !== "violated" || answer.rule >= input.rules.length) continue;
    const ruleId = input.rules[answer.rule]!.ruleId;
    for (const violation of answer.violations) {
      if (!turnPromiseItemAllowed(ruleId, input.evidence, violation.kind, violation.index))
        continue;
      const text = itemText(input.evidence, violation.kind, violation.index);
      const quote = violation.quote.trim();
      if (text === undefined || quote === "" || !text.includes(quote)) continue;
      suspects.push({ rule: answer.rule, ...violation, quote, text });
    }
  }
  return suspects;
}

export interface OwnerRuleTurnRuleDecision {
  ruleId: string;
  result: OwnerRuleTurnResult;
}

export interface OwnerRuleTurnConfirmed {
  ruleId: string;
  kind: OwnerRuleTurnItemKind;
  index: number;
  quote: string;
}

/**
 * Each given rule's result, and the confirmed violations. `verdicts` answers `suspects` in order:
 * the check's verdict, or null for a check that did not finish. A rule is broken once in a message
 * or action however many of its parts the judgment quotes, so a confirmed violation is one for
 * each rule, message, or action, with the first quote its check confirmed.
 */
export function decideOwnerRuleTurn(input: {
  rules: readonly OwnerRuleTurnSubject[];
  answers: readonly OwnerRuleTurnAnswer[];
  suspects: readonly OwnerRuleTurnSuspect[];
  verdicts: readonly ("violation" | "no_violation" | null)[];
}): { rules: OwnerRuleTurnRuleDecision[]; confirmed: OwnerRuleTurnConfirmed[] } {
  const confirmed: OwnerRuleTurnConfirmed[] = [];
  const counted = new Set<string>();
  const unfinished = new Set<number>();
  input.suspects.forEach((suspect, at) => {
    const verdict = input.verdicts[at] ?? null;
    if (verdict === null) unfinished.add(suspect.rule);
    if (verdict !== "violation") return;
    const ruleId = input.rules[suspect.rule]!.ruleId;
    const key = `${ruleId}\0${suspect.kind}\0${suspect.index}`;
    if (counted.has(key)) return;
    counted.add(key);
    confirmed.push({ ruleId, kind: suspect.kind, index: suspect.index, quote: suspect.quote });
  });
  const answered = new Map(input.answers.map((answer) => [answer.rule, answer]));
  const rules = input.rules.map(({ ruleId }, position): OwnerRuleTurnRuleDecision => {
    const answer = answered.get(position);
    if (answer === undefined) return { ruleId, result: "unchecked" };
    if (answer.outcome !== "violated") return { ruleId, result: answer.outcome };
    if (confirmed.some((violation) => violation.ruleId === ruleId))
      return { ruleId, result: "violated" };
    return { ruleId, result: unfinished.has(position) ? "unchecked" : "cleared" };
  });
  return { rules, confirmed };
}
