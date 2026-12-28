// What the rule review decides about standing rules (rule lifecycle, "The rule review"): which of
// two rules was stated first, what an overlap of two standing rules ends, and what an ending ends.
// Every unknown leaves the rules as they are.
import { canonicalJson, sha256 } from "./integrity.js";
import type { KnowledgeRuleEndedPart } from "./knowledge-rule-ended-parts.js";
import type {
  KnowledgeRuleEndingFact,
  KnowledgeRuleEndingVerdict,
} from "./knowledge-rule-ending-contract.js";
import {
  decideFromConflictCheck,
  type KnowledgeRuleConflictDecision,
  type KnowledgeRuleConflictVerdict,
  type KnowledgeRuleForCheck,
} from "./knowledge-rule-conflict.js";
import type { KnowledgeRuleChangeRequest } from "./knowledge-rule-lifecycle.js";
import { normalizedRuleText, ruleTextWithout } from "./knowledge-rule-replaced-parts.js";
import type { KnowledgeRuleEndingCandidate } from "./knowledge-rule-survey-contract.js";

/** When the owner stated a rule's present text, as an interval: a record may give only its bounds. */
export interface KnowledgeRuleStatementTime {
  earliest: string;
  latest: string;
}

/**
 * The two rules in the order the owner stated them, or null when their times cannot tell. The later
 * statement is the owner's present word, so an order that is a guess must decide nothing.
 */
export function knowledgeRuleStatementOrder<
  Rule extends { statedAt: KnowledgeRuleStatementTime | null },
>(left: Rule, right: Rule): { older: Rule; newer: Rule } | null {
  if (left.statedAt === null || right.statedAt === null) return null;
  const before = (one: KnowledgeRuleStatementTime, other: KnowledgeRuleStatementTime) =>
    Date.parse(one.latest) < Date.parse(other.earliest);
  if (before(left.statedAt, right.statedAt)) return { older: left, newer: right };
  if (before(right.statedAt, left.statedAt)) return { older: right, newer: left };
  return null;
}

export type StandingRulePairDecision =
  | { outcome: "decided"; decision: KnowledgeRuleConflictDecision }
  /** The older rule still asks for something the newer one does not, so both stand. */
  | { outcome: "kept"; reason: "repeats_in_part" | "nothing_shown" };

/**
 * What a checked overlap of two standing rules decides. A contradiction gives way to the later
 * statement, whole or in part. A repeat ends the older rule only when nothing of it is left: the
 * owner reversed nothing, and marking sentences the newer rule asks for too would tell nobody
 * anything new.
 */
export function decideStandingRulePair(input: {
  older: KnowledgeRuleForCheck;
  newer: KnowledgeRuleForCheck;
  verdict: KnowledgeRuleConflictVerdict;
}): StandingRulePairDecision {
  const decision = decideFromConflictCheck({
    ...input,
    newer: { ...input.newer, kind: "active_rule" },
  });
  if (decision === null) return { outcome: "kept", reason: "nothing_shown" };
  if (input.verdict.relation === "repeat" && decision.kind === "replaced_part")
    return { outcome: "kept", reason: "repeats_in_part" };
  return { outcome: "decided", decision };
}

/** What a sentence is made of; list marks and heading marks left between sentences are not words. */
const WORDS = /[\p{L}\p{N}]/u;

export type KnowledgeRuleEndingDecision =
  | {
      outcome: "ended";
      decision:
        | (KnowledgeRuleChangeRequest & { kind: "state" })
        | { kind: "ended_part"; part: KnowledgeRuleEndedPart };
    }
  | { outcome: "stands"; reason: "not_ended" | "unknown" | "unverified" };

/**
 * What a checked ending decides. It ends something only when the answer cites a fact it was given
 * and every sentence it names is in the rule's text, the sentence in question among the ended ones.
 * What it names both as ended and as remaining remains. The whole rule ends only when the answer
 * leaves no word of it out: words it names in no list were not judged, so they still hold.
 */
export function decideKnowledgeRuleEnding(input: {
  text: string;
  candidate: Pick<KnowledgeRuleEndingCandidate, "quote" | "endsWhen">;
  facts: readonly KnowledgeRuleEndingFact[];
  verdict: KnowledgeRuleEndingVerdict;
}): KnowledgeRuleEndingDecision {
  const { verdict } = input;
  if (verdict.outcome !== "ended") return { outcome: "stands", reason: verdict.outcome };
  const text = normalizedRuleText(input.text);
  const offered = new Map(input.facts.map((fact) => [fact.id, fact]));
  const remains = verdict.remains.map(normalizedRuleText);
  const asksNothing = verdict.asksNothing.map(normalizedRuleText);
  const named = [...new Set(verdict.endedSentences.map(normalizedRuleText))];
  if (
    verdict.facts.length === 0 ||
    !verdict.facts.every((id) => offered.has(id)) ||
    ![...named, ...remains, ...asksNothing].every(
      (sentence) => sentence !== "" && text.includes(sentence),
    )
  )
    return { outcome: "stands", reason: "unverified" };
  const sentences = named.filter(
    (sentence) => !remains.some((held) => held.includes(sentence) || sentence.includes(held)),
  );
  const quote = normalizedRuleText(input.candidate.quote);
  if (!sentences.some((sentence) => sentence.includes(quote) || quote.includes(sentence)))
    return { outcome: "stands", reason: "unverified" };
  const unjudged = WORDS.test(ruleTextWithout(text, [...sentences, ...asksNothing]));
  if (remains.length > 0 || unjudged)
    return {
      outcome: "ended",
      decision: {
        kind: "ended_part",
        part: { sentences, endsWhen: input.candidate.endsWhen, checkRef: verdict.checkRef },
      },
    };
  return {
    outcome: "ended",
    decision: {
      kind: "state",
      toState: "retired",
      reason: "ended",
      by: "lervo",
      evidenceRefs: [
        verdict.checkRef,
        ...verdict.facts.map((id) => sha256(canonicalJson(offered.get(id)))),
      ],
    },
  };
}
