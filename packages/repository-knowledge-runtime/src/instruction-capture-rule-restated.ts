// ADR-0938: what happens to a rule's source when the owner states the rule again while it is in
// force. The rule's text does not change, but the owner said it later, and later words win. So the
// source keeps the newest statement beside the words the rule came from: its time dates the rule,
// and a correction has to quote it.
import { ownerSaid } from "@lervo/repository-knowledge";

import { teamAgentNames } from "./instruction-capture-owner-turn.js";
import {
  fitsPrivateRecord,
  withinRecordBound,
  withRuleCheck,
  type RuleSourceCheck,
} from "./instruction-capture-rule-check.js";
import { ruleSourceOf, type RuleSourceRecord } from "./instruction-capture-rule-source-record.js";
import {
  newestSaidAt,
  readRuleSource,
  updateRuleSource,
  withCheckAlone,
  type RuleSource,
  type RuleSourceMessage,
  type RuleSourceTurn,
} from "./instruction-capture-rule-source.js";

/**
 * The turns that state a rule later than its source knows, oldest first. A message the source
 * already holds is no later than itself, and one of no known time is not known to be later. A rule
 * with no source on this Mac takes every turn.
 */
export function turnsSaidSince(
  source: RuleSource | null,
  turns: readonly RuleSourceTurn[],
): RuleSourceTurn[] {
  if (source === null) return [...turns];
  const known = newestSaidAt(source.messages);
  const held = new Set(source.messages.flatMap(({ messageId }) => messageId ?? []));
  return turns
    .filter(({ messageId }) => messageId === null || !held.has(messageId))
    .filter(({ saidAt }) => saidAt !== null && (known === null || saidAt > known))
    .sort((left, right) => (left.saidAt! < right.saidAt! ? -1 : 1));
}

/** Whether a turn states the rule later than its source knows; otherwise the turns add nothing. */
export async function saysRuleAnew(
  root: string,
  ruleId: string,
  turns: readonly RuleSourceTurn[],
): Promise<boolean> {
  return turnsSaidSince(await readRuleSource(root, ruleId), turns).length > 0;
}

/** The words of the owner's newest statement of a rule; null when it was stated only once. */
export function restatedOwnerWords(source: RuleSource): string[] | null {
  // Each message of a restatement has one entry, and they are the last ones; the words before them
  // are quotes, which need not be as many as their messages.
  const words = source.messages.flatMap((message, index) =>
    message.statedAgain === undefined
      ? []
      : [source.ownerWords[source.ownerWords.length - source.messages.length + index] ?? ""],
  );
  return words.length === 0 ? null : words;
}

/** The source without a restatement the rule's text does not rest on, which a newer one replaces. */
function withoutRestatement(source: RuleSource): Pick<RuleSource, "messages" | "ownerWords"> {
  const beside = source.messages.filter(({ statedAgain }) => statedAgain === "beside").length;
  const messages = source.messages
    .slice(0, source.messages.length - beside)
    .map(({ via, messageId, saidAt }) => ({ via, messageId, saidAt }));
  return {
    messages,
    ownerWords: source.ownerWords.slice(0, source.ownerWords.length - beside),
  };
}

/** The source with the turns said since it as the newest statement beside the rule's own words. */
function withNewestStatement(
  source: RuleSource,
  since: readonly RuleSourceTurn[],
  check: RuleSourceCheck,
  wordsOf: (turn: RuleSourceTurn) => string,
): RuleSource {
  const earlier = withoutRestatement(source);
  const messages: RuleSourceMessage[] = since.map(({ via, messageId, saidAt }) => ({
    via,
    messageId,
    saidAt,
    statedAgain: "beside",
  }));
  const kept = (words: readonly string[]): RuleSource => ({
    ...source,
    messages: [...earlier.messages, ...messages],
    ownerWords: [...earlier.ownerWords, ...words],
    checks: withRuleCheck(source.checks, check),
  });
  const whole = kept(since.map(wordsOf));
  // A record past the read bound reads as no source at all. The time is what later words win by,
  // so it is kept without the words, and a correction from the earlier ones is still refused.
  // What the checks compared goes first, before any of the owner's words.
  return fitsPrivateRecord(withinRecordBound(whole)) ? whole : kept(since.map(() => ""));
}

/**
 * Keeps the owner's newest words for a rule in force, which the independent check agreed say that
 * rule. The words the rule came from, who said each sentence, and its cited sections stay. Only the
 * newest statement is kept beside them, so the source does not grow each time. Which words are the
 * newest is decided from the source as it is when it is written.
 */
export async function keepRestatedOwnerWords(root: string, input: RuleSourceRecord): Promise<void> {
  // Only a quote is looked for in what the owner said, without the names it is addressed to.
  const addressees = input.quotes.length === 0 ? [] : await teamAgentNames(root);
  const wordsOf = ({ turn }: RuleSourceTurn): string => {
    if (input.quotes.length === 0) return turn;
    const said = input.quotes.filter((quote) => ownerSaid(turn, quote, addressees));
    return (said.length > 0 ? said : input.quotes).join("\n\n");
  };
  await updateRuleSource(root, input.ruleId, (source) => {
    if (source === null) return input.turns.length === 0 ? null : ruleSourceOf(input);
    const since = turnsSaidSince(source, input.turns);
    return since.length === 0
      ? withCheckAlone(source, input.check)
      : withNewestStatement(source, since, input.check, wordsOf);
  });
}
