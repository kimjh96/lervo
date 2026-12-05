import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";

import { Presence } from "../../../ui/Presence";
import { useAgentStore } from "../../agents";
import type { ChoiceQuestion, QuestionFate } from "../model/question-fates";
import { SpanText } from "./question-time";
import styles from "./QuestionLine.module.css";
import { useQuestions } from "./questions-context";

/** The name of the agent that asked, or null in a conversation without agents. */
function useAskerName(itemId: string): string | null {
  const askerId = useQuestions().askerOf(itemId);
  return useAgentStore(
    (store) => store.agents.find((agent) => agent.agentId === askerId)?.displayName ?? null,
  );
}

/** What the line says for each fate, with the words that do not move. */
function FateWords(props: { question: ChoiceQuestion; fate: QuestionFate }) {
  const { question, fate } = props;
  const { show, reveal } = useQuestions();
  const name = useAskerName(question.itemId);
  const count = question.choices.questions.length;
  switch (fate.kind) {
    case "waiting":
      return (
        <button
          type="button"
          className={styles.waiting}
          onClick={() => show(question.itemId, "options")}
        >
          <span className={styles.dot} aria-hidden="true" />
          <FormattedMessage id="conversation.question.waiting" values={{ count }} />
        </button>
      );
    case "answered":
      return fate.late ? (
        <span className={styles.settled}>
          <FormattedMessage
            id="conversation.question.answeredLater"
            values={{
              after: <SpanText ms={fate.afterMs} />,
              link: (chunks: ReactNode) => (
                <button type="button" className={styles.link} onClick={() => reveal(fate.answerId)}>
                  {chunks}
                </button>
              ),
            }}
          />
        </span>
      ) : (
        <span className={styles.settled}>
          <FormattedMessage id="conversation.question.answered" />
        </span>
      );
    case "withdrawn":
      return (
        <span className={styles.settled}>
          <FormattedMessage
            id="conversation.question.withdrawn"
            values={{ count, name: name ?? <FormattedMessage id="conversation.question.agent" /> }}
          />
        </span>
      );
    case "closed":
      return (
        <span className={styles.settled}>
          <FormattedMessage id="conversation.question.unanswered" values={{ count }} />
        </span>
      );
    case "unknown":
      return (
        <span className={styles.settled}>
          <FormattedMessage id="conversation.question.asked" values={{ count }} />
        </span>
      );
  }
}

/**
 * Where an agent asked questions with choices (Lervo ADE sessions, "Questions"). The questions
 * themselves wait in the card above the reply card; the conversation keeps one line in their
 * place: "3 questions · Answer below" while they wait, which opens its asker's tab, and then what
 * became of them. A change crossfades in place.
 */
export function QuestionLine(props: { question: ChoiceQuestion }) {
  const fate = useQuestions().threads.fates.get(props.question.itemId) ?? {
    kind: "unknown" as const,
  };
  return (
    <Presence className={styles.line} contentKey={fate.kind} enterOnMount={false}>
      <FateWords question={props.question} fate={fate} />
    </Presence>
  );
}
