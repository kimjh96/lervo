import { type ReactNode, useEffect, useState } from "react";
import { FormattedMessage } from "react-intl";
import { LineButton, Presence } from "@lervo/ui";

import type { ReadMessage } from "../whole-messages";
import styles from "../notice-details.module.css";

/**
 * The beginning until the line opens, then the whole message once it is read. A failed reading
 * keeps the beginning and says so under it; pressing that tries again.
 */
export function WholeMessage(props: {
  read: NonNullable<ReadMessage>;
  message: string;
  opened: boolean;
  start: ReactNode;
}) {
  const { read, message, opened } = props;
  const [whole, setWhole] = useState<string | "failed" | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!opened) return;
    let current = true;
    read(message).then(
      (text) => current && setWhole(text),
      () => current && setWhole("failed"),
    );
    return () => {
      current = false;
    };
  }, [read, message, opened, tries]);
  const shown = opened && whole !== null && whole !== "failed";
  return (
    <>
      <Presence dwell={false} enterOnMount={false}>
        {shown ? null : props.start}
      </Presence>
      <Presence dwell={false} enterOnMount={false}>
        {shown ? <p className={styles.words}>{whole}</p> : null}
      </Presence>
      <Presence dwell={false} enterOnMount={false}>
        {opened && whole === "failed" ? (
          <div className={styles.retry}>
            <LineButton
              room="hover"
              width="content"
              onClick={() => {
                setWhole(null);
                setTries((count) => count + 1);
              }}
            >
              <FormattedMessage id="notice.work_message_unsure.unread" />
            </LineButton>
          </div>
        ) : null}
      </Presence>
    </>
  );
}
