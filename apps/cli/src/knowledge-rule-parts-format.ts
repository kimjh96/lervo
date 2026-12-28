// How a command quotes the sentences of an owner rule that a later one replaced, or that hold again
// (ADR-1063): one line each, with the quotation the stored rule has.
import { normalizedRuleText, type KnowledgeRuleReturnedPart } from "@lervo/repository-knowledge";

export function quotedSentences(sentences: readonly string[]): string {
  return sentences.map((sentence) => `"${normalizedRuleText(sentence)}"`).join(", ");
}

/** The values a message about sentences that hold again takes. */
export function returnedPartValues(entry: KnowledgeRuleReturnedPart): {
  sentences: string;
  ruleId: string;
  by: string;
} {
  return { sentences: quotedSentences(entry.sentences), ruleId: entry.ruleId, by: entry.by };
}
