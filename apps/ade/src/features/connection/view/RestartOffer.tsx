import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";

import { Button } from "../../../ui/Button";
import { Presence } from "../../../ui/Presence";
import styles from "./UpdateNotice.module.css";

/**
 * The sidebar footer's offer to restart into something newer: its sentence and Restart. A new
 * sentence, such as a failure's, crossfades in place (motion, "Changing in place").
 */
export function RestartOffer(props: {
  sentenceKey: string;
  sentence: ReactNode;
  onRestart: () => void;
}) {
  return (
    <div className={styles.notice} role="status">
      {/* A block, so the sentence wraps in the narrow sidebar instead of ending in an ellipsis. */}
      <Presence className={styles.text} contentKey={props.sentenceKey}>
        {props.sentence}
      </Presence>
      <Button variant="outlined" onClick={props.onRestart}>
        <FormattedMessage id="connection.update.restart" />
      </Button>
    </div>
  );
}
