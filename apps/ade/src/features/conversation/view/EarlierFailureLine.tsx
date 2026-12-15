import { FormattedMessage } from "react-intl";
import { InlineAlert, Presence, TextButton } from "@lervo/ui";

import { earlierRetryable, type EarlierFailure } from "../model/earlier-failure";
import styles from "./Conversation.module.css";

/**
 * Where the list ends, why its earlier page could not be read, by its code, and "Try again" when
 * reading it again can succeed (ADE sessions, "Reading earlier pages"). It stands above the list,
 * outside the box the view watches for rows that change, so the reader's place holds as it comes.
 */
export function EarlierFailureLine(props: { failure: EarlierFailure | null; onRetry: () => void }) {
  const { failure } = props;
  return (
    <Presence dwell={false} className={styles.earlier}>
      {failure === null ? null : (
        <div className={styles.earlierLine}>
          <InlineAlert size="meta">
            <FormattedMessage id="conversation.earlierFailed" values={{ code: failure.code }} />
          </InlineAlert>
          {/* motion: Fixed parts */}
          {earlierRetryable(failure.code) ? (
            <TextButton tone="link" onClick={props.onRetry}>
              <FormattedMessage id="conversation.earlierRetry" />
            </TextButton>
          ) : null}
        </div>
      )}
    </Presence>
  );
}
