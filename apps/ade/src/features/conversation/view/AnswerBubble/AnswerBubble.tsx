import { FormattedMessage } from "react-intl";

import { useAgentStore } from "../../../agents";
import { type AnswerOf, answerRows } from "../../model/question-fates";
import styles from "./AnswerBubble.module.css";
import { SpanText } from "../SpanText/SpanText";

/**
 * The owner's answer to an agent's questions with choices, in their bubble (Lervo ADE sessions,
 * "Questions"; approved mockup "B", pli_bfbc69c6). A chosen answer reads each question's header
 * beside what was chosen, since the questions themselves left the conversation with their card.
 * An answer that something else came before, such as another agent's turn, first quotes whom it
 * answers and how long before the question was asked: "Answers to Yuna · asked 2 hours earlier".
 */
export function AnswerBubble(props: {
  answer: AnswerOf;
  /** The agent that asked; null in a conversation without agents. */
  askerId: string | null;
  text: string;
  createdAtMs: number;
  className: string | undefined;
}) {
  const { askerId } = props;
  const { question, late } = props.answer;
  const name = useAgentStore(
    (store) => store.agents.find((agent) => agent.agentId === askerId)?.displayName ?? null,
  );
  const rows = answerRows(question, props.text);
  return (
    <div className={props.className}>
      {/* motion: A message arrives live */}
      {late ? (
        <p className={styles.quote}>
          <FormattedMessage
            id="conversation.question.answers"
            values={{
              name: name ?? <FormattedMessage id="conversation.question.agent" />,
              before: <SpanText ms={props.createdAtMs - question.createdAtMs} />,
            }}
          />
        </p>
      ) : null}
      {/* motion: A message arrives live */}
      {rows === null ? (
        <p className={styles.text}>{props.text}</p>
      ) : (
        <dl className={styles.rows}>
          {rows.map((row, index) => (
            // A question has no identity beyond its place in one immutable item.
            <div key={index} className={styles.row}>
              <dt className={styles.asked}>{row.asked}</dt>
              <dd className={styles.said}>{row.said}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
