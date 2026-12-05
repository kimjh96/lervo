import { createContext, type PropsWithChildren, useContext } from "react";

import type { QuestionThreads } from "../model/question-fates";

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

const AnswerContext = createContext<AnswerQuestion | undefined>(undefined);
const QuestionsContext = createContext<QuestionsView>(EMPTY);

/** How the conversation answers its agents' questions; without it, choices show as text. */
export function QuestionAnswers(props: PropsWithChildren<{ answer: AnswerQuestion | undefined }>) {
  return <AnswerContext.Provider value={props.answer}>{props.children}</AnswerContext.Provider>;
}

/** The timeline's questions with choices, for its rows and the card above the reply card. */
export function Questions(props: PropsWithChildren<{ view: QuestionsView }>) {
  return <QuestionsContext.Provider value={props.view}>{props.children}</QuestionsContext.Provider>;
}

export function useAnswerQuestion(): AnswerQuestion | undefined {
  return useContext(AnswerContext);
}

export function useQuestions(): QuestionsView {
  return useContext(QuestionsContext);
}
