import { FormattedMessage } from "react-intl";

import type { RunningTask } from "../../../workspaces";
import { runningForOf } from "../../model/elapsed";
import styles from "../agent-list-row.module.css";

/** Something that runs for the agent above it: its own words, its kind, and how long it has run. */
export function TaskEntry(props: { task: RunningTask; now: number }) {
  const { task } = props;
  return (
    <p className={styles.under}>
      <span className={styles.text}>{task.description}</span>
      <span className={styles.time}>
        <FormattedMessage id="conversation.background.kindName" values={{ kind: task.kind }} />
      </span>
      <span className={styles.time}>
        <FormattedMessage
          id="conversation.background.elapsed"
          values={runningForOf(props.now - task.startedAtMs)}
        />
      </span>
    </p>
  );
}
