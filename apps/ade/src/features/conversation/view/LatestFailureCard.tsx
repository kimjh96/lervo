import { FormattedMessage } from "react-intl";
import { FloatingCard, InlineAlert, Presence } from "@lervo/ui";

import { shownLatestFailure } from "../model/latest-failure";
import { useConversationStore } from "../model/store";
import type { ConversationWindow } from "../model/window";
import styles from "./Conversation.module.css";

/**
 * Above "Jump to latest", why the jump could not show the newest page, by its code (ADE motion,
 * "Following the stream"). The jump stays where it is, so pressing it again reads that page again.
 * It floats on glass with the jump, out of the list, so nothing the reader reads moves for it.
 */
export function LatestFailureCard(props: {
  /**
   * The conversation's window, not what the list holds for the reader: a failure shows only while
   * the window still ends at its read, and the list's held rows end before what arrived since.
   */
  window: ConversationWindow;
}) {
  const failure = shownLatestFailure(
    useConversationStore((store) => store.latestFailure),
    props.window,
  );
  return (
    <Presence dwell={false}>
      {failure === null ? null : (
        <FloatingCard className={styles.latestFailure}>
          <InlineAlert size="meta">
            <FormattedMessage id="conversation.latestFailed" values={{ code: failure.code }} />
          </InlineAlert>
        </FloatingCard>
      )}
    </Presence>
  );
}
