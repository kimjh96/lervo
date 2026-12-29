import type { KeyboardEvent } from "react";
import { FormattedMessage } from "react-intl";
import { Chip } from "@lervo/ui";

import { AgentMark } from "../../../agents";
import type { ChoiceQuestion } from "../../model/question-fates";
import styles from "./AskerTab.module.css";
import { useAsker } from "../use-asker";

/** One asker's tab: its mark, its name, and how many questions it asks. */
export function AskerTab(props: {
  question: ChoiceQuestion;
  current: boolean;
  onShow: () => void;
}) {
  const agent = useAsker(props.question.itemId);
  return (
    <Chip
      size="md"
      role="tab"
      selected={props.current}
      leadingMark={agent !== undefined}
      tabIndex={props.current ? 0 : -1}
      onClick={props.onShow}
      onKeyDown={moveTab}
    >
      {/* motion: Fixed parts */}
      {agent === undefined ? null : <AgentMark agent={agent} size="sm" />}
      <span>{agent?.displayName ?? <FormattedMessage id="conversation.question.agent" />}</span>
      <span className={styles.count}>{props.question.choices.questions.length}</span>
    </Chip>
  );
}

/** Moves between the askers' tabs with the arrow keys, as a tab list does. */
function moveTab(event: KeyboardEvent<HTMLButtonElement>) {
  const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
  const list = event.currentTarget.parentElement;
  if (step === 0 || list === null) return;
  const tabs = [...list.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const at = tabs.findIndex((tab) => tab === document.activeElement);
  const next = tabs[(at + step + tabs.length) % tabs.length];
  if (next === undefined) return;
  event.preventDefault();
  // Showing its agent's questions puts the focus on the arriving tab (`QuestionCard`).
  next.click();
}
