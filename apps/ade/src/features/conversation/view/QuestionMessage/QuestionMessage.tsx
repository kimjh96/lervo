import type { ConversationItem } from "@lervo/session-host-contract";

import { AgentText } from "../AgentText/AgentText";
import styles from "../message-lines.module.css";
import { QuestionLine } from "../QuestionLine/QuestionLine";
import { useAnswerQuestion } from "../questions-context";

/**
 * An agent's question. One with choices that the interface can answer waits in the card above the
 * reply card, and keeps one line here (Lervo ADE sessions, "Questions"); any other shows as the
 * agent's text.
 */
export function QuestionMessage({
  item,
}: {
  item: Extract<ConversationItem, { kind: "question" }>;
}) {
  const answers = useAnswerQuestion() !== undefined;
  const { choices } = item;
  if (choices === undefined || !answers)
    return <AgentText text={item.text} className={styles.question} />;
  return <QuestionLine question={{ ...item, choices }} />;
}
