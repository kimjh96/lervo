import styles from "../message-lines.module.css";
import { AgentText } from "../AgentText/AgentText";

/** A question's text in the card above the reply card, as the agent's message renders it. */
export function QuestionText(props: { text: string }) {
  return <AgentText text={props.text} className={styles.agent} />;
}
