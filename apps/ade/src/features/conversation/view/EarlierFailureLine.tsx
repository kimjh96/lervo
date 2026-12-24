import type { Ref } from "react";
import { FormattedMessage } from "react-intl";
import { InlineAlert, Presence, TextButton } from "@lervo/ui";

import { earlierRetryable, shownEarlierFailure } from "../model/earlier-failure";
import { useConversationStore } from "../model/store";
import type { ConversationWindow } from "../model/window";
import styles from "./Conversation.module.css";

/**
 * Where the list ends, why its earlier page could not be read, by its code, and "Try again" when
 * reading it again can succeed (ADE sessions, "Reading earlier pages"). It stands above the first
 * row, and the list measures it (`ref`) as the room the rows start below. While the conversation
 * goes on before the list's first row, its place stays open at that end, empty until a read fails,
 * so the line comes where a reader resting there looks. The last page can be read and still wait to
 * land (`usePageLanding`): a place that closed as it was read pulled the rows of a reader at the top
 * up by its 62 px (pli_efba0c62).
 */
export function EarlierFailureLine({
  window,
  startsConversation,
  onRetry,
  ref,
}: {
  /** The window the list shows; a failure shows only while the window still starts at its read. */
  window: ConversationWindow;
  /** Whether the list's first row is the conversation's first. */
  startsConversation: boolean;
  onRetry: () => void;
  ref: Ref<HTMLDivElement>;
}) {
  const failure = shownEarlierFailure(
    useConversationStore((store) => store.earlierFailure),
    window,
  );
  return (
    <div ref={ref} className={styles.earlier} data-earlier={startsConversation ? undefined : ""}>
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
