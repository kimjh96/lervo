import { FormattedMessage } from "react-intl";
import { InlineAlert, Presence, TextButton } from "@lervo/ui";

import { earlierRetryable, shownEarlierFailure } from "../model/earlier-failure";
import { useConversationStore } from "../model/store";
import type { ConversationWindow } from "../model/window";
import styles from "./Conversation.module.css";

/**
 * Where the list ends, why its earlier page could not be read, by its code, and "Try again" when
 * reading it again can succeed (ADE sessions, "Reading earlier pages"). It stands above the first
 * row, in the room above the rows. While earlier rows remain, placed or not yet read, its place
 * stays open, empty until a read fails, so the line comes into a place the reader already sees
 * and moves no row.
 */
export function EarlierFailureLine({
  window,
  holdsEarlier,
  onRetry,
}: {
  /** The window the list shows; a failure shows only while the window still starts at its read. */
  window: ConversationWindow;
  /** Whether earlier rows remain above the placed rows, read or not. */
  holdsEarlier: boolean;
  onRetry: () => void;
}) {
  const failure = shownEarlierFailure(
    useConversationStore((store) => store.earlierFailure),
    window,
  );
  return (
    <div className={styles.earlier} data-earlier={holdsEarlier ? "" : undefined}>
      <Presence dwell={false}>
        {failure === null ? null : (
          <div className={styles.earlierLine}>
            <InlineAlert size="meta">
              <FormattedMessage id="conversation.earlierFailed" values={{ code: failure.code }} />
            </InlineAlert>
            {/* motion: Fixed parts */}
            {earlierRetryable(failure.code) ? (
              <TextButton tone="link" onClick={onRetry}>
                <FormattedMessage id="conversation.earlierRetry" />
              </TextButton>
            ) : null}
          </div>
        )}
      </Presence>
    </div>
  );
}
