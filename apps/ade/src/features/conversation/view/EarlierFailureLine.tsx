import { FormattedMessage } from "react-intl";
import { InlineAlert, Presence, TextButton } from "@lervo/ui";

import { earlierRetryable, shownEarlierFailure } from "../model/earlier-failure";
import { useConversationStore } from "../model/store";
import type { ConversationWindow } from "../model/window";
import styles from "./Conversation.module.css";

/**
 * Where the list ends, why its earlier page could not be read, by its code, and "Try again" when
 * reading it again can succeed (ADE sessions, "Reading earlier pages"). It stands above the list,
 * outside the box the view watches for rows that change. While earlier pages remain, its place
 * stays open at that end, empty until a read fails, so the line comes where a reader resting there
 * looks and nothing they read moves for it.
 */
export function EarlierFailureLine(props: {
  /** The window the list shows; a failure shows only while the window still starts at its read. */
  window: ConversationWindow;
  onRetry: () => void;
}) {
  const failure = shownEarlierFailure(
    useConversationStore((store) => store.earlierFailure),
    props.window,
  );
  return (
    <div className={styles.earlier} data-earlier={props.window.hasEarlier ? "" : undefined}>
      <Presence dwell={false}>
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
    </div>
  );
}
