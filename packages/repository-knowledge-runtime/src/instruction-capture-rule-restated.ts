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
import {
  newestSaidAt,
  readRuleSource,
  recordRuleSource,
  writeRuleSource,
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

/**
 * Keeps only how the check judged the rule: the source already holds these words, or newer ones. A
 * source whose words leave no room for a check stays as it is, because one past the bound reads as
 * no source at all.
 */
async function keepCheckAlone(
  root: string,
  source: RuleSource,
  check: RuleSourceCheck,
): Promise<void> {
  const judged = { ...source, checks: withRuleCheck(source.checks, check) };
  if (fitsPrivateRecord(withinRecordBound(judged))) await writeRuleSource(root, judged);
}

/**
 * Keeps the owner's newest words for a rule in force, which the independent check agreed say that
 * rule. The words the rule came from, who said each sentence, and its cited sections stay. Only the
 * newest statement is kept beside them, so the source does not grow each time.
 */
export async function keepRestatedOwnerWords(
  root: string,
  input: {
    ruleId: string;
    statement: string;
    exceptions: readonly string[];
    turns: readonly RuleSourceTurn[];
    /** The sentences an agent quoted from the turns; none when the rule came from the message. */
    quotes: readonly string[];
    /** ADR-0959: how the check judged the rule by these words. */
    check: RuleSourceCheck;
    now: Date;
  },
): Promise<void> {
  const source = await readRuleSource(root, input.ruleId);
  if (source === null) return recordRuleSource(root, input);
  const since = turnsSaidSince(source, input.turns);
  if (since.length === 0) return keepCheckAlone(root, source, input.check);
  const addressees = await teamAgentNames(root);
  const wordsOf = ({ turn }: RuleSourceTurn): string => {
    if (input.quotes.length === 0) return turn;
    const said = input.quotes.filter((quote) => ownerSaid(turn, quote, addressees));
    return (said.length > 0 ? said : input.quotes).join("\n\n");
  };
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
    checks: withRuleCheck(source.checks, input.check),
  });
  const whole = kept(since.map(wordsOf));
  // A record past the read bound reads as no source at all. The time is what later words win by,
  // so it is kept without the words, and a correction from the earlier ones is still refused.
  // What the checks compared goes first, before any of the owner's words.
  const fits = fitsPrivateRecord(withinRecordBound(whole));
  await writeRuleSource(root, fits ? whole : kept(since.map(() => "")));
}
