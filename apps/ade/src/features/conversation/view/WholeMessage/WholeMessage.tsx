import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";
import { LineButton, Presence } from "@lervo/ui";

import styles from "../notice-details.module.css";
import type { WholeMessageRead } from "./use-whole-message";

/**
 * The beginning until the line opens, then the whole message once it is read. A failed reading
 * keeps the beginning and says so under it; pressing that tries again. The disclosure around it
 * moves the space of it all, so the two cross in one place.
 */
export function WholeMessage(props: { whole: WholeMessageRead; start: ReactNode }) {
  const { words, failed, retry } = props.whole;
  return (
    <>
      <Presence contentKey={words === null ? "start" : "whole"} dwell={false} enterOnMount={false}>
        {words === null ? props.start : <p className={styles.words}>{words}</p>}
      </Presence>
      <Presence dwell={false} enterOnMount={false}>
        {failed ? (
          <div className={styles.retry}>
            <LineButton room="hover" width="content" onClick={retry}>
              <FormattedMessage id="notice.work_message_unsure.unread" />
            </LineButton>
          </div>
        ) : null}
      </Presence>
    </>
  );
}
