// ADR-0938: an owner rule whose text misstates the owner's words is corrected from the words kept
// beside it. A rule's words stay on this Mac while the rule lives, long after the seven days a
// message is kept, so a correction reads them there and nowhere else: they can correct only the
// rule they came from.
import {
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
  generatedRuleReader,
  ownerSaid,
  ownerSaidOnlyPart,
} from "@lervo/repository-knowledge";

import { teamAgentNames, type OwnerQuoteRefusal } from "./instruction-capture-owner-turn.js";
import { readRuleSource, type RuleSource } from "./instruction-capture-rule-source.js";
import { restatedOwnerWords } from "./instruction-capture-rule-restated.js";
import { readStoreInstructionPlanning } from "./instruction-store-planning.js";

/** The rule a correction states again, with the owner's words kept beside it. */
export interface CorrectedRule {
  ruleId: string;
  path: string;
  text: string;
  source: RuleSource;
}

export type RuleCorrectionRefusal =
  | OwnerQuoteRefusal
  | "corrected_rule_not_in_force"
  /** The owner stated the rule again since the quoted words, and later words win. */
  | "newest_owner_words_not_quoted";

/**
 * The rule in force that `quotes` may correct: every quote is a whole sentence of the words kept
 * beside that rule, and one is of the owner's newest statement of it. A rule this Mac keeps no words
 * for has none a quote can be found in.
 */
export async function findCorrectedRule(
  root: string,
  ruleId: string,
  quotes: readonly string[],
): Promise<
  { status: "found"; rule: CorrectedRule } | { status: "refused"; reasonId: RuleCorrectionRefusal }
> {
  const path = `${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/${ruleId}.md`;
  const store = await readStoreInstructionPlanning(root);
  const text = await (store?.readTarget ?? generatedRuleReader(root))(path);
  if (text === null) return { status: "refused", reasonId: "corrected_rule_not_in_force" };
  const source = await readRuleSource(root, ruleId);
  if (source === null) return { status: "refused", reasonId: "owner_words_not_found" };
  const addressees = await teamAgentNames(root);
  const saidIn = (kept: readonly string[], quote: string) =>
    kept.some((words) => ownerSaid(words, quote, addressees));
  const missing = quotes.filter((quote) => !saidIn(source.ownerWords, quote));
  if (missing.length === 0) {
    const newest = restatedOwnerWords(source);
    return newest !== null && !quotes.some((quote) => saidIn(newest, quote))
      ? { status: "refused", reasonId: "newest_owner_words_not_quoted" }
      : { status: "found", rule: { ruleId, path, text, source } };
  }
  const onlyPart = missing.every((quote) =>
    source.ownerWords.some((words) => ownerSaidOnlyPart(words, quote, addressees)),
  );
  return {
    status: "refused",
    reasonId: onlyPart ? "owner_words_partial" : "owner_words_not_found",
  };
}
