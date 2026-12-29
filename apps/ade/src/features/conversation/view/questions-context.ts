import { createContext, useContext } from "react";

import type { AnswerOf, QuestionFate, QuestionThreads } from "../model/question-fates";

/** Sends the person's answers to the question `itemId` names; rejects with the failure. */
export type AnswerQuestion = (
  itemId: string,
  questionId: string,
  answers: Readonly<Record<string, string>>,
) => Promise<void>;

/**
 * The timeline's questions with choices as the conversation and the card above the reply card
 * share them: what became of each, the agent that asked each, which waiting question the card
 * shows, and how to bring one into view.
 */
export interface QuestionsView {
  readonly threads: QuestionThreads;
  /** The agent that asked a question, by its item ID; null in a conversation without agents. */
  readonly askerOf: (itemId: string) => string | null;
  /** The waiting question the card shows; the first one asked when none was chosen. */
  readonly shown: string | null;
  /**
   * Shows a waiting question in the card and moves the focus there: to its options from its line
   * in the conversation, or to its tab from the card's tabs.
   */
  readonly show: (itemId: string, to: FocusTarget) => void;
  /** Scrolls the conversation to an item, such as the answer a question's line points to. */
  readonly reveal: (itemId: string) => void;
  /** The owner's latest ask to see a question: counted, so the card moves the focus once for each. */
  readonly focus: { readonly seq: number; readonly to: FocusTarget };
}

/** Where the card puts the focus when the owner asks to see a question. */
export type FocusTarget = "options" | "tab";

const EMPTY: QuestionsView = {
  threads: { fates: new Map(), answers: new Map(), waiting: [] },
  askerOf: () => null,
  shown: null,
  show: () => undefined,
  reveal: () => undefined,
  focus: { seq: 0, to: "options" },
};

/** The question with choices that one row asks or answers, with what the row does about it. */
export interface RowQuestion extends Pick<QuestionsView, "show" | "reveal"> {
  /** What became of the question the row asks. */
  readonly fate: QuestionFate | undefined;
  /** The question the owner's message in the row answers. */
  readonly answer: AnswerOf | undefined;
  /** The agent that asked; null in a conversation without agents. */
  readonly askerId: string | null;
}

/** The question the row of `itemId` asks or answers; undefined for every other row. */
export function rowQuestion(view: QuestionsView, itemId: string): RowQuestion | undefined {
  const fate = view.threads.fates.get(itemId);
  const answer = view.threads.answers.get(itemId);
  if (fate === undefined && answer === undefined) return undefined;
  const askerId = view.askerOf(answer?.question.itemId ?? itemId);
  return { fate, answer, askerId, show: view.show, reveal: view.reveal };
}

const AnswerContext = createContext<AnswerQuestion | undefined>(undefined);
const QuestionsContext = createContext<QuestionsView>(EMPTY);

const RowContext = createContext<RowQuestion | undefined>(undefined);

/** Gives a row the question it asks or answers, if any. */
export const RowQuestionProvider = RowContext.Provider;

/** The question the row asks or answers, if any. */
export const useRowQuestion = (): RowQuestion | undefined => useContext(RowContext);

/** How the conversation answers its agents' questions; without it, choices show as text. */
export const QuestionAnswers = AnswerContext.Provider;

/** The timeline's questions with choices, for the card above the reply card and the line under it. */
export const Questions = QuestionsContext.Provider;

export function useAnswerQuestion(): AnswerQuestion | undefined {
  return useContext(AnswerContext);
}

export function useQuestions(): QuestionsView {
  return useContext(QuestionsContext);
}
