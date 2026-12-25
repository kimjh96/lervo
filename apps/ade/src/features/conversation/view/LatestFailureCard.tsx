import { FormattedMessage } from "react-intl";
import { FloatingCard, InlineAlert, Presence } from "@lervo/ui";

import { shownLatestFailure } from "../model/latest-failure";
import { useConversationStore } from "../model/store";
import styles from "./Conversation.module.css";

/**
 * Above "Jump to latest", why the jump could not show the newest page, by its code (ADE motion,
 * "Following the stream"). The jump stays where it is, so pressing it again reads that page again.
 * It floats on glass with the jump, out of the list, so nothing the reader reads moves for it. The
 * failure is told by the window it was read for, the lead's own: a room's timeline ends at whichever
 * agent spoke last, so against it a failed jump showed nothing (pli_49250145).
 */
export function LatestFailureCard() {
  const failure = useConversationStore((store) =>
    shownLatestFailure(store.latestFailure, store.window),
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
