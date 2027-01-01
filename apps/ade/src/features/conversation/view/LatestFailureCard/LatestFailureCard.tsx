import { FormattedMessage } from "react-intl";
import { FloatingCard, InlineAlert, Presence } from "@lervo/ui";

import { shownLatestFailure } from "../../model/latest-failure";
import { useRoomStore } from "../../model/room-store";
import { useConversationStore } from "../../model/store";
import styles from "./LatestFailureCard.module.css";

/**
 * Above "Jump to latest", why the jump could not show the newest page, by its code (ADE motion,
 * "Following the stream"). The jump stays where it is, so pressing it again reads that page again.
 * It floats on glass with the jump, out of the list, so nothing the reader reads moves for it. The
 * failure is told by the window it was read for, the lead's or a joined agent's own: a room's timeline ends at whichever
 * agent spoke last, so against it a failed jump showed nothing (pli_49250145). It leaves with the
 * jump once the reader stands at the live end (`live`).
 */
export function LatestFailureCard(props: { live: boolean }) {
  const lead = useConversationStore((store) =>
    shownLatestFailure(store.latestFailure, store.window),
  );
  const member = useRoomStore(({ latestFailure, members }) =>
    shownLatestFailure(latestFailure, members[latestFailure?.sessionId ?? ""]?.window),
  );
  const failure = lead ?? member;
  return (
    <Presence arrival="rise">
      {props.live || failure === null ? null : (
        <FloatingCard className={styles.latestFailure}>
          <InlineAlert size="meta">
            <FormattedMessage id="conversation.latestFailed" values={{ code: failure.code }} />
          </InlineAlert>
        </FloatingCard>
      )}
    </Presence>
  );
}
