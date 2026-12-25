// What the source of an owner rule holds, and how one is made from the owner's words. Each sentence of
// the rule is labelled by where it is found: in a message the owner sent, in the agent reply the
// owner answered, or neither, when it is an agent's wording that the independent check agreed with.
// It reads and writes nothing; `instruction-capture-rule-source.ts` keeps the sources.
import { ownerSaid, ownerSentences } from "@lervo/repository-knowledge";

import type { RuleSourceCheck } from "./instruction-capture-rule-check.js";

/**
 * `owner_words`: the sentence is in a message the owner sent in the app. `confirmed_at_terminal`:
 * it is in a request a person confirmed at a terminal, which may be text they pasted, so it is not
 * named the owner's words. `owner_saw_proposal`: it is in the agent reply the owner answered in the
 * app, so the owner saw it. `checked_wording`: none of these; an agent worded it, and the
 * independent check agreed that the owner's words say it.
 */
export type RuleSentenceLabel =
  "owner_words" | "confirmed_at_terminal" | "owner_saw_proposal" | "checked_wording";

/** A message of the owner's that a rule came from. */
export interface RuleSourceMessage {
  /** Sent in the app, or a request a person confirmed at a terminal. */
  via: "app" | "terminal";
  /** The app's number for it; null at a terminal, or when the message is no longer kept. */
  messageId: string | null;
  /** When the owner said it, as the core kept it; null when that is no longer known. */
  saidAt: string | null;
  /**
   * ADR-0938: set on the messages of the owner's newest statement of a rule that was already in
   * force. `beside`: the rule's text came from the earlier words alone. `within`: the text was
   * written again since, from these words too.
   */
  statedAgain?: "beside" | "within";
}

/** A message as a rule written from it keeps it. */
const writtenFrom = ({
  via,
  messageId,
  saidAt,
  statedAgain,
}: RuleSourceMessage): RuleSourceMessage => ({
  via,
  messageId,
  saidAt,
  ...(statedAgain === undefined ? {} : { statedAgain: "within" }),
});

/**
 * ADR-0809: a canonical document section the rule takes content from. The repository document is
 * canonical, so only its coordinates and the hash of the text the rule was last judged on are kept.
 */
export interface RuleSourceCitedSection {
  path: string;
  heading: string;
  /** sha256 of the section text the rule last agreed with. */
  contentHash: string;
  /**
   * Set when the section changed and the rule no longer agrees with the owner's words and the
   * sections together, or the section is gone: the text it was judged on (`null` when gone), when,
   * and the check's reasons. Cleared when a later judgment agrees.
   */
  diverged?: { contentHash: string | null; at: string; reasonIds: string[] };
}

export interface RuleSource {
  schemaVersion: 1;
  ruleId: string;
  recordedAt: string;
  messages: RuleSourceMessage[];
  sentences: { text: string; label: RuleSentenceLabel; message: number | null }[];
  /** The owner's words behind the rule, as quoted, or the message when none were quoted. */
  ownerWords: string[];
  /** ADR-0809: sections the owner's words point to; absent when the rule cites none. */
  citedSections?: RuleSourceCitedSection[];
  /**
   * When the last judgment of the changed sections gave no valid answer, so the rule waits before
   * it is asked again and other due rules get the cycle's calls. Cleared by a judgment.
   */
  citedJudgmentFailedAt?: string;
  /**
   * ADR-0959: how the check judged the rule, the newest of each occasion, oldest first. Absent from
   * a source kept before this was, so what was compared then is unknown.
   */
  checks?: RuleSourceCheck[];
}

/** A message of the owner's a rule was checked against, with the reply it answered. */
export interface RuleSourceTurn extends RuleSourceMessage {
  turn: string;
  precedingAgentTurn: string | null;
}

function label(
  sentence: string,
  turns: readonly RuleSourceTurn[],
): { label: RuleSentenceLabel; message: number | null } {
  const said = turns.findIndex((turn) => ownerSaid(turn.turn, sentence));
  if (said >= 0)
    return {
      label: turns[said]!.via === "terminal" ? "confirmed_at_terminal" : "owner_words",
      message: said,
    };
  const proposed = turns.findIndex(
    (turn) =>
      // In the app the owner sees the reply before answering it.
      turn.via === "app" &&
      turn.precedingAgentTurn !== null &&
      ownerSaid(turn.precedingAgentTurn, sentence),
  );
  if (proposed >= 0) return { label: "owner_saw_proposal", message: proposed };
  return { label: "checked_wording", message: null };
}

/** The owner's words a rule was checked against, and how the check judged it. */
export interface RuleSourceRecord {
  ruleId: string;
  statement: string;
  exceptions: readonly string[];
  turns: readonly RuleSourceTurn[];
  /** The sentences an agent quoted from the owner; none when the rule came from a message. */
  quotes: readonly string[];
  /** ADR-0809: the canonical sections the rule was checked against. */
  citedSections?: ReadonlyArray<{ path: string; heading: string; contentHash: string }>;
  check: RuleSourceCheck;
  now: Date;
}

/** Each sentence of a rule's statement and exceptions, labelled by who said it. */
export function ruleSourceOf(input: RuleSourceRecord): RuleSource {
  const sentences = [input.statement, ...input.exceptions]
    .flatMap(ownerSentences)
    .map((text) => ({ text, ...label(text, input.turns) }));
  const words = input.quotes.length > 0 ? input.quotes : input.turns.map((turn) => turn.turn);
  return {
    schemaVersion: 1,
    ruleId: input.ruleId,
    recordedAt: input.now.toISOString(),
    messages: input.turns.map(writtenFrom),
    sentences,
    ownerWords: [...words],
    ...(input.citedSections === undefined || input.citedSections.length === 0
      ? {}
      : {
          citedSections: input.citedSections.map(({ path, heading, contentHash }) => ({
            path,
            heading,
            contentHash,
          })),
        }),
    checks: [input.check],
  };
}

/** A rule written again from the words another rule's source keeps, and how the check judged it. */
export interface CorrectedRuleSourceRecord {
  ruleId: string;
  statement: string;
  exceptions: readonly string[];
  corrected: RuleSource;
  citedSections: ReadonlyArray<{ path: string; heading: string; contentHash: string }>;
  check: RuleSourceCheck;
  now: Date;
}

/**
 * ADR-0938: the source of a rule that corrects another from the words kept beside it. The words and
 * the messages are the corrected rule's own, so nothing said is lost or takes a newer time. A
 * sentence that rule already had keeps who said it; a new one is the owner's only when it is in the
 * kept words, and names a message only when there is just one it can be from.
 */
export function correctedRuleSourceOf(input: CorrectedRuleSourceRecord): RuleSource {
  const { messages, sentences, ownerWords } = input.corrected;
  const known = new Map(sentences.map((sentence) => [sentence.text, sentence]));
  const ownerLabel: RuleSentenceLabel = messages.some((message) => message.via === "terminal")
    ? "confirmed_at_terminal"
    : "owner_words";
  const labelled = (text: string): RuleSource["sentences"][number] =>
    known.get(text) ??
    (ownerWords.some((words) => ownerSaid(words, text))
      ? { text, label: ownerLabel, message: messages.length === 1 ? 0 : null }
      : { text, label: "checked_wording", message: null });
  return {
    schemaVersion: 1,
    ruleId: input.ruleId,
    recordedAt: input.now.toISOString(),
    messages: messages.map(writtenFrom),
    sentences: [input.statement, ...input.exceptions].flatMap(ownerSentences).map(labelled),
    ownerWords: [...ownerWords],
    ...(input.citedSections.length === 0
      ? {}
      : {
          citedSections: input.citedSections.map(({ path, heading, contentHash }) => ({
            path,
            heading,
            contentHash,
          })),
        }),
    checks: [input.check],
  };
}

/**
 * When the newest of these messages was said; null when no time is known. The messages of one
 * statement all have a time or none has, so an unknown time beside a known one is that of earlier
 * words the owner has since stated again.
 */
export function newestSaidAt(messages: readonly { saidAt: string | null }[]): string | null {
  const times = messages.flatMap(({ saidAt }) => (saidAt === null ? [] : [saidAt]));
  return times.sort().at(-1) ?? null;
}
