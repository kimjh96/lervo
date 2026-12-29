// The sentences of a rule that asked for something that has ended (rule lifecycle, "The rule
// review"). The rest of the rule stays in force: the rule keeps its text and its state, and its
// profile names the ended sentences and what showed that they ended.
import { canonicalJson } from "./integrity.js";
import {
  normalizedRuleText,
  validReplacedPartCheckRef,
  validReplacedSentences,
} from "./knowledge-rule-replaced-parts.js";

/** What of this rule has ended. */
export interface KnowledgeRuleEndedPart {
  /** The ended sentences, each quoted from this rule's text. */
  sentences: string[];
  /** What was to be observed when they had ended, in one sentence. */
  endsWhen: string;
  /** The check that found it observed. */
  checkRef: string;
}

export const MAXIMUM_ENDS_WHEN_CHARACTERS = 600;

export function validEndsWhen(value: unknown): value is string {
  return (
    typeof value === "string" && value.trim() !== "" && value.length <= MAXIMUM_ENDS_WHEN_CHARACTERS
  );
}

/** Whether `value` is a non-empty list of distinct ended parts. */
export function validKnowledgeRuleEndedParts(value: unknown): value is KnowledgeRuleEndedPart[] {
  if (!Array.isArray(value) || value.length === 0) return false;
  const seen = new Set<string>();
  for (const entry of value as unknown[]) {
    if (entry === null || typeof entry !== "object") return false;
    const { sentences, endsWhen, checkRef } = entry as Partial<KnowledgeRuleEndedPart>;
    if (
      Object.keys(entry).length !== 3 ||
      !validReplacedSentences(sentences) ||
      !validEndsWhen(endsWhen) ||
      !validReplacedPartCheckRef(checkRef)
    )
      return false;
    const key = canonicalJson(sentences.map(normalizedRuleText));
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

/**
 * `parts` with `part` added. A sentence an earlier part already names stays under that part, so the
 * list never outgrows the text.
 */
export function withEndedPart(
  parts: readonly KnowledgeRuleEndedPart[] | undefined,
  part: KnowledgeRuleEndedPart,
): KnowledgeRuleEndedPart[] {
  const told = new Set((parts ?? []).flatMap((entry) => entry.sentences.map(normalizedRuleText)));
  const sentences = part.sentences.filter((sentence) => {
    const text = normalizedRuleText(sentence);
    return !told.has(text) && told.add(text);
  });
  return [...(parts ?? []), ...(sentences.length === 0 ? [] : [{ ...part, sentences }])];
}

/** The parts whose sentences the text still holds. */
export function currentEndedParts(
  parts: readonly KnowledgeRuleEndedPart[] | undefined,
  text: string,
): KnowledgeRuleEndedPart[] {
  const normalized = normalizedRuleText(text);
  return (parts ?? []).flatMap((part) => {
    const sentences = part.sentences.filter((sentence) =>
      normalized.includes(normalizedRuleText(sentence)),
    );
    return sentences.length === 0 ? [] : [{ ...part, sentences }];
  });
}
