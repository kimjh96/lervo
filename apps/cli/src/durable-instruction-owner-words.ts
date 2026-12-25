// Whose words an owner rule is checked against. An agent submits most rules, so its request is
// never taken as the owner's words: it quotes the owner, and the quote must be in a turn the owner
// wrote. Only a person at an interactive terminal states a rule without quoting one.
import { ownerWordsExcerpt, type EarlierOwnerTurn } from "@lervo/repository-knowledge";
import {
  findCorrectedRule,
  findOwnerTurns,
  ownerQuoteRefusal,
  ownerTurnsBefore,
  type CorrectedRule,
  type RuleCorrectionRefusal,
  type RuleSourceTurn,
} from "@lervo/repository-knowledge-runtime";

import type { TerminalConfirmation } from "./terminal-confirmation.js";

/** The owner's words a rule is compared with, and the agent reply they answered. */
export interface OwnerRuleWords {
  /** The owner's turns in full. */
  text: string;
  precedingAgentTurn: string | null;
  /**
   * ADR-0953: what the owner said before these words in the same conversation, oldest first. It
   * shows what the words are about; it backs no obligation of its own.
   */
  earlierTurns: readonly EarlierOwnerTurn[];
  /** The sentences an agent quoted; none when a person stated the rule at a terminal. */
  quotes: readonly string[];
  /** What a check is given of the turns, when that is less than all of it. */
  excerpt: string | null;
  /** Each message of the owner's the words came from, for the rule's source. */
  turns: readonly RuleSourceTurn[];
  /** ADR-0938: the rule in force these words are kept beside, when they correct it. */
  corrects?: CorrectedRule;
}

export type OwnerWordsRefusal = "owner_words_missing" | RuleCorrectionRefusal;

export type OwnerRuleSource =
  { status: "owner"; words: OwnerRuleWords } | { status: "refused"; reasonId: OwnerWordsRefusal };

/** What is wrong with a refused quote, in words, and what to do when quoting again can work. */
export const quoteRefusalSentence = (reasonId: OwnerWordsRefusal): string =>
  reasonId === "owner_words_partial"
    ? "The owner said the quoted words, but a quote is only part of a sentence, and a part can say the opposite of the whole. Quote the whole sentence, from its first word to its last."
    : "The quoted words are in no message the owner sent in the app in the last seven days.";

const MAXIMUM_QUOTES = 8;

/** The `ownerWords` of an intake request: up to eight verbatim quotes, or none. */
export function parseOwnerWords(value: unknown): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > MAXIMUM_QUOTES ||
    value.some((quote) => typeof quote !== "string" || quote.trim() === "")
  )
    throw new Error(
      `Instruction intake ownerWords is one to ${MAXIMUM_QUOTES} sentences quoted from the owner.`,
    );
  return value as string[];
}

const RULE_ID = /^rule_[a-f0-9]{24}$/u;

/** The `corrects` of an intake request: the ID of the rule in force to state again, or none. */
export function parseCorrects(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string" || !RULE_ID.test(value))
    throw new Error("Instruction intake corrects is one rule ID, such as rule_<24 hex digits>.");
  return value;
}

/** All the words kept beside a rule, said when they were, once the quotes are found in them. */
async function keptRuleWords(
  repositoryRoot: string,
  ruleId: string,
  quotes: readonly string[],
  now: Date,
): Promise<OwnerRuleSource> {
  if (quotes.length === 0) return { status: "refused", reasonId: "owner_words_missing" };
  const found = await findCorrectedRule(repositoryRoot, ruleId, quotes);
  if (found.status === "refused") return found;
  const { ownerWords, messages } = found.rule.source;
  const text = ownerWords.join("\n\n");
  return {
    status: "owner",
    words: {
      text,
      precedingAgentTurn: null,
      // Older words than seven days are kept beside the rule alone, and have none.
      earlierTurns: await ownerTurnsBefore(repositoryRoot, {
        messageIds: messages.map((message) => message.messageId),
        now,
      }),
      quotes: ownerWords,
      excerpt: null,
      turns: messages.map((message) => ({ ...message, turn: text, precedingAgentTurn: null })),
      corrects: found.rule,
    },
  };
}

export async function resolveOwnerRuleSource(input: {
  repositoryRoot: string;
  request: string;
  ownerWords: readonly string[];
  /** ADR-0938: the rule in force to state again from the words kept beside it. */
  corrects?: string | null;
  now: Date;
  confirm: TerminalConfirmation;
}): Promise<OwnerRuleSource> {
  if (input.corrects != null)
    return keptRuleWords(input.repositoryRoot, input.corrects, input.ownerWords, input.now);
  if (input.ownerWords.length > 0) {
    const turns = await findOwnerTurns(input.repositoryRoot, input.ownerWords, input.now);
    if (turns === null)
      return {
        status: "refused",
        reasonId: await ownerQuoteRefusal(input.repositoryRoot, input.ownerWords, input.now),
      };
    const excerpts = turns.map((turn) => ownerWordsExcerpt(turn.turn, input.ownerWords));
    return {
      status: "owner",
      words: {
        text: turns.map((turn) => turn.turn).join("\n\n"),
        precedingAgentTurn: turns.at(-1)!.precedingAgentTurn,
        earlierTurns: await ownerTurnsBefore(input.repositoryRoot, {
          messageIds: turns.map((turn) => turn.messageId ?? null),
          now: input.now,
        }),
        quotes: input.ownerWords,
        excerpt: excerpts.some((excerpt) => excerpt.omitted)
          ? excerpts.map((excerpt) => excerpt.text).join("\n\n")
          : null,
        turns: turns.map((turn) => ({
          turn: turn.turn,
          precedingAgentTurn: turn.precedingAgentTurn,
          // Only messages sent in the app are kept as the owner's turns.
          via: "app" as const,
          messageId: turn.messageId ?? null,
          saidAt: turn.recordedAt,
        })),
      },
    };
  }
  const answer = await input.confirm("Record this request as your own rule? Type yes to confirm: ");
  if (answer === true)
    return {
      status: "owner",
      words: {
        text: input.request,
        precedingAgentTurn: null,
        earlierTurns: [],
        quotes: [],
        excerpt: null,
        turns: [
          {
            turn: input.request,
            precedingAgentTurn: null,
            via: "terminal" as const,
            messageId: null,
            saidAt: input.now.toISOString(),
          },
        ],
      },
    };
  if (answer === false) throw new Error("The rule was not confirmed. Nothing was stored.");
  return { status: "refused", reasonId: "owner_words_missing" };
}
