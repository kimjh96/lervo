import type { Ref } from "react";
import { FormattedMessage } from "react-intl";
import { InlineAlert, Presence, TextButton } from "@lervo/ui";

import { earlierRetryable, shownEarlierFailure } from "../model/earlier-failure";
import { useConversationStore } from "../model/store";
import styles from "./Conversation.module.css";

/**
 * Where the list ends, why its earlier page could not be read, by its code, and "Try again" when
 * reading it again can succeed (ADE sessions, "Reading earlier pages"). It stands above the first
 * row, and the list measures it (`ref`) as the room the rows start below. While earlier pages
 * remain, its place stays open at that end, empty until a read fails, so the line comes where a
 * reader resting there looks. Both are told by the window the page was read for, the lead's own: a
 * room's timeline leaves out what the team sent each other, so it can start at another item.
 */
export function EarlierFailureLine({
  onRetry,
  ref,
}: {
  onRetry: () => void;
  ref: Ref<HTMLDivElement>;
}) {
  const failure = useConversationStore((store) =>
    shownEarlierFailure(store.earlierFailure, store.window),
  );
  const hasEarlier = useConversationStore((store) => store.window.hasEarlier);
  return (
    <div ref={ref} className={styles.earlier} data-earlier={hasEarlier ? "" : undefined}>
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
