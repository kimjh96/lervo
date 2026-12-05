// What became of each agent question with choices in one timeline (Lervo ADE sessions,
// "Questions"): the card above the reply card holds the ones that wait, and the conversation keeps a
// line where each was asked.
import type { Choices, ConversationItem } from "@lervo/session-host-contract";

import { laneOf } from "./questions";

/** A question that can be answered in the interface: it carries its choices. */
export type ChoiceQuestion = Extract<ConversationItem, { kind: "question" }> & {
  readonly choices: Choices;
};

/**
 * What became of a question with choices: it waits for the owner; the owner answered it, by
 * choosing or in their own words, `late` when something else came between; the agent went on
 * without an answer (`withdrawn`); its turn ended without one (`closed`); or the window ends before
 * anything follows it (`unknown`).
 */
export type QuestionFate =
  | { readonly kind: "waiting" }
  | {
      readonly kind: "answered";
      readonly answerId: string;
      readonly afterMs: number;
      readonly late: boolean;
    }
  | { readonly kind: "withdrawn" }
  | { readonly kind: "closed" }
  | { readonly kind: "unknown" };

/** The owner's message that answered a question with choices. */
export interface AnswerOf {
  readonly question: ChoiceQuestion;
  /** Something else came between the question and the answer, so the answer quotes it. */
  readonly late: boolean;
}

export interface QuestionThreads {
  /** Each question with choices by its item ID. */
  readonly fates: ReadonlyMap<string, QuestionFate>;
  /** Each answer by its item ID. */
  readonly answers: ReadonlyMap<string, AnswerOf>;
  /** The questions that wait, in the order asked: at most one for each agent's session. */
  readonly waiting: readonly ChoiceQuestion[];
}

/** The notices that end a turn, so a question before one of them closed without an answer. */
const TURN_ENDS: ReadonlySet<string> = new Set([
  "turn_stopped",
  "provider_turn_failed",
  "stopped_with_work",
  "stopped_work_left",
]);

/** An item a person or an agent said or did, as opposed to a Lervo line. */
function spoken(item: ConversationItem): boolean {
  return (
    item.kind === "user_message" ||
    item.kind === "agent_message" ||
    item.kind === "tool_activity" ||
    item.kind === "question"
  );
}

function hasChoices(item: ConversationItem): item is ChoiceQuestion {
  return item.kind === "question" && item.choices !== undefined;
}

interface Pending {
  readonly question: ChoiceQuestion;
  /**
   * What other sessions said after the question: each item by its ID, and each of the owner's
   * turns by the copy the timeline shows, so another session's copy of the very turn that answers
   * the question never makes the answer late (Orin, pli_18e385d1).
   */
  readonly passed: Set<string>;
}

/**
 * Reads the fates of a timeline's questions with choices. Each session follows its own question
 * with the owner's answer, the agent's next item, or a notice that the turn ended; another
 * session's items between them make the answer late. Lervo lines that end no turn, such as a room
 * line, change nothing. A question nothing follows waits only while the window reaches the
 * conversation's end, as `openQuestions` once said.
 *
 * `items` holds every session's items, the copies of the owner's turn the timeline folds included:
 * an answer the same as one the owner gave another agent shortly before is such a copy, and still
 * answers its own session's question (Orin, pli_18e385d1). `copies` names the copy the timeline
 * shows for each folded one, so the answer points to a message on screen.
 */
export function questionThreads(
  items: readonly ConversationItem[],
  reachesEnd: boolean,
  copies: ReadonlyMap<string, string> = new Map(),
): QuestionThreads {
  const fates = new Map<string, QuestionFate>();
  const answers = new Map<string, AnswerOf>();
  const pending = new Map<string, Pending>();
  for (const item of items) {
    const lane = laneOf(item.itemId);
    const asked = pending.get(lane);
    if (asked !== undefined) {
      const { question } = asked;
      if (item.kind === "user_message") {
        const answerId = copies.get(item.itemId) ?? item.itemId;
        const late = [...asked.passed].some((said) => said !== answerId);
        fates.set(question.itemId, {
          kind: "answered",
          answerId,
          afterMs: Math.max(0, item.createdAtMs - question.createdAtMs),
          late,
        });
        if (!answers.has(answerId)) answers.set(answerId, { question, late });
        pending.delete(lane);
      } else if (spoken(item)) {
        fates.set(question.itemId, { kind: "withdrawn" });
        pending.delete(lane);
      } else if (item.kind === "lervo_notice" && TURN_ENDS.has(item.code)) {
        fates.set(question.itemId, { kind: "closed" });
        pending.delete(lane);
      }
    }
    if (spoken(item))
      for (const [other, waiting] of pending)
        if (other !== lane) waiting.passed.add(copies.get(item.itemId) ?? item.itemId);
    if (hasChoices(item)) pending.set(lane, { question: item, passed: new Set() });
  }
  const waiting: ChoiceQuestion[] = [];
  for (const { question } of pending.values()) {
    fates.set(question.itemId, reachesEnd ? { kind: "waiting" } : { kind: "unknown" });
    if (reachesEnd) waiting.push(question);
  }
  waiting.sort((a, b) => a.createdAtMs - b.createdAtMs);
  return { fates, answers, waiting };
}

/**
 * The answer's lines beside the questions they answer, in the order asked, when it reads as one
 * line for each question, as a chosen answer does; null for a reply in other words.
 */
export function answerRows(
  question: ChoiceQuestion,
  text: string,
): readonly { readonly asked: string; readonly said: string }[] | null {
  const lines = text.split("\n");
  const { questions } = question.choices;
  if (lines.length !== questions.length || lines.some((line) => line.trim() === "")) return null;
  return questions.map((asked, index) => ({
    asked: asked.header === "" ? asked.question : asked.header,
    said: lines[index] ?? "",
  }));
}

/** A span of time in the largest unit a person reads it in, rounded down. */
export type Span =
  | { readonly unit: "moment"; readonly count: 0 }
  | { readonly unit: "minute" | "hour" | "day"; readonly count: number };

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export function spanOf(ms: number): Span {
  if (ms >= DAY_MS) return { unit: "day", count: Math.floor(ms / DAY_MS) };
  if (ms >= HOUR_MS) return { unit: "hour", count: Math.floor(ms / HOUR_MS) };
  if (ms >= MINUTE_MS) return { unit: "minute", count: Math.floor(ms / MINUTE_MS) };
  return { unit: "moment", count: 0 };
}
