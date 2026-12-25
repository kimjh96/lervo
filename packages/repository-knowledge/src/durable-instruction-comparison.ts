// ADR-0959: what the independent check set side by side to reach its verdict: each piece of a
// rule's text, the words that state it, and how the two compare. Only a pair whose text really
// stands in what the check was given counts; everything else is reported as unknown. A comparison
// never changes the verdict: a missing or unusable one leaves the verdict as the check gave it.
import { providerOutputSchema } from "@lervo/schemas";
import { ownerSentences } from "./owner-words.js";

/** How a piece of the rule compares with the words that state it. */
export const RULE_COMPARISON_JUDGMENTS = [
  "same",
  "added",
  "dropped",
  "narrower",
  "wider",
  "changed",
] as const;
export type RuleComparisonJudgment = (typeof RULE_COMPARISON_JUDGMENTS)[number];

/** Bounds on one answer, so a kept comparison stays small beside the owner's words. */
export const MAXIMUM_COMPARED_PAIRS = 12;
export const MAXIMUM_COMPARED_TEXT_CHARACTERS = 400;

/** The part of the provider's response schema that carries the comparison. */
export const ruleComparisonsSchema = providerOutputSchema({
  type: "array",
  maxItems: MAXIMUM_COMPARED_PAIRS,
  items: {
    type: "object",
    additionalProperties: false,
    properties: {
      words: { type: "string", maxLength: MAXIMUM_COMPARED_TEXT_CHARACTERS },
      ruleText: { type: "string", maxLength: MAXIMUM_COMPARED_TEXT_CHARACTERS },
      judgment: { type: "string", enum: RULE_COMPARISON_JUDGMENTS },
    },
    required: ["words", "ruleText", "judgment"],
  },
} as const);

/** Which text of the check's input the words stand in, found by Lervo and not said by the check. */
export type ComparedWordsSource =
  "owner_words" | "earlier_owner_words" | "answered_reply" | "cited_section" | "earlier_rule";

export interface ComparedPair {
  /** The words that state it; null when the check found none. */
  words: { text: string; source: ComparedWordsSource } | null;
  /** The rule's text; null when the rule leaves the words out. */
  ruleText: string | null;
  judgment: RuleComparisonJudgment;
}

/**
 * Why no comparison is known. `comparison_missing`: the answer carried none. `comparison_invalid`:
 * it was not a list. `comparison_unverified`: no pair's text stands in what the check was given.
 * `comparison_too_large`: it did not fit the private record it is kept in.
 */
export type RuleComparisonUnknownReason =
  "comparison_missing" | "comparison_invalid" | "comparison_unverified" | "comparison_too_large";

export type RuleComparison =
  | {
      status: "compared";
      pairs: ComparedPair[];
      /** Pairs left out because their text is not in what the check was given. */
      unverifiedPairs: number;
      /** Sentences of the rule no pair speaks of, so how they were judged is unknown. */
      uncomparedRuleText: string[];
    }
  | { status: "unknown"; reason: RuleComparisonUnknownReason };

/** What the check was given, as its request names it. */
export interface ComparedRequestTexts {
  untrustedOwnerText: string;
  untrustedPrecedingAgentTurn: string | null;
  untrustedOwnerQuotes?: readonly string[];
  untrustedEarlierTurns?: ReadonlyArray<{ ownerTurn: string; precedingAgentTurn: string | null }>;
  untrustedCitedSections?: ReadonlyArray<{ text: string }>;
  replaces: ReadonlyArray<{ text: string | null }>;
  restates?: { text: string | null };
  corrects?: { text: string | null };
  proposedRule: { title: string | null; statement: string | null; exceptions: readonly string[] };
}

const collapsed = (text: string): string => text.replace(/\s+/gu, " ").trim();
const holds = (texts: ReadonlyArray<string | null | undefined>, part: string): boolean =>
  texts.some((text) => typeof text === "string" && collapsed(text).includes(part));

/** The first source the words stand in; the owner's own words win over a text that repeats them. */
function sourceOf(words: string, given: ComparedRequestTexts): ComparedWordsSource | null {
  const turns = given.untrustedEarlierTurns ?? [];
  const sources: ReadonlyArray<[ComparedWordsSource, ReadonlyArray<string | null | undefined>]> = [
    ["owner_words", [given.untrustedOwnerText, ...(given.untrustedOwnerQuotes ?? [])]],
    ["earlier_owner_words", turns.map((turn) => turn.ownerTurn)],
    ["cited_section", (given.untrustedCitedSections ?? []).map((section) => section.text)],
    [
      "earlier_rule",
      [given.corrects?.text, given.restates?.text, ...given.replaces.map((rule) => rule.text)],
    ],
    [
      "answered_reply",
      [given.untrustedPrecedingAgentTurn, ...turns.map((turn) => turn.precedingAgentTurn)],
    ],
  ];
  return sources.find(([, texts]) => holds(texts, words))?.[0] ?? null;
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.length <= MAXIMUM_COMPARED_TEXT_CHARACTERS
    ? collapsed(value)
    : null;

/** One pair as the check gave it; null when its text or its judgment cannot be confirmed. */
function verifiedPair(value: unknown, given: ComparedRequestTexts): ComparedPair | null {
  const pair = value as { words?: unknown; ruleText?: unknown; judgment?: unknown } | null;
  if (pair === null || typeof pair !== "object") return null;
  const words = text(pair.words);
  const ruleText = text(pair.ruleText);
  const judgment = RULE_COMPARISON_JUDGMENTS.find((known) => known === pair.judgment);
  if (words === null || ruleText === null || judgment === undefined) return null;
  // Only what the rule adds has no words, and only what it drops has no rule text.
  if (words === "" && judgment !== "added") return null;
  if (ruleText === "" && judgment !== "dropped") return null;
  const { title, statement, exceptions } = given.proposedRule;
  if (ruleText !== "" && !holds([title, statement, ...exceptions], ruleText)) return null;
  const source = words === "" ? null : sourceOf(words, given);
  if (words !== "" && source === null) return null;
  return {
    words: source === null ? null : { text: words, source },
    ruleText: ruleText === "" ? null : ruleText,
    judgment,
  };
}

/** The rule's sentences that no pair quotes any part of. */
function uncompared(pairs: readonly ComparedPair[], given: ComparedRequestTexts): string[] {
  const { title, statement, exceptions } = given.proposedRule;
  const quoted = pairs.flatMap(({ ruleText }) =>
    ruleText === null ? [] : ownerSentences(ruleText),
  );
  return [title, statement, ...exceptions]
    .flatMap((part) => (part === null ? [] : ownerSentences(part)))
    .filter(
      (sentence) => !quoted.some((part) => sentence.includes(part) || part.includes(sentence)),
    );
}

/** Reads the check's comparison against the texts it was given; it never throws. */
export function readRuleComparison(value: unknown, given: ComparedRequestTexts): RuleComparison {
  if (value === undefined) return { status: "unknown", reason: "comparison_missing" };
  if (!Array.isArray(value)) return { status: "unknown", reason: "comparison_invalid" };
  if (value.length === 0) return { status: "unknown", reason: "comparison_missing" };
  const pairs = value
    .slice(0, MAXIMUM_COMPARED_PAIRS)
    .flatMap((item) => verifiedPair(item, given) ?? []);
  if (pairs.length === 0) return { status: "unknown", reason: "comparison_unverified" };
  return {
    status: "compared",
    pairs,
    unverifiedPairs: value.length - pairs.length,
    uncomparedRuleText: uncompared(pairs, given),
  };
}
