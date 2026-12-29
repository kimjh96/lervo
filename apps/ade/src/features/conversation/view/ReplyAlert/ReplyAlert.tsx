import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";
import { InlineAlert, Presence } from "@lervo/ui";

import styles from "./ReplyAlert.module.css";
import type { NoticeWords } from "../attaching";
import { type CommandFailure, FailureLine } from "../FailureLine/FailureLine";

/** What failed under the reply card: a line that opens to its code, with its ways on beside it. */
export type ReplyFailure = CommandFailure & { readonly actions?: ReactNode };

/**
 * The line under the reply card: a failure to send or route, else an attachment notice. One
 * replacing another crossfades in place (ADE motion, "Changing in place").
 */
export function ReplyAlert(props: { alert: ReplyFailure | null; notice: NoticeWords | null }) {
  const { alert, notice } = props;
  return (
    <Presence
      dwell={alert === null}
      className={styles.error}
      contentKey={alert !== null ? alert.id : notice !== null ? "attachments" : "none"}
    >
      {alert === null ? (
        notice === null ? null : (
          <InlineAlert size="meta">
            <FormattedMessage {...notice} />
          </InlineAlert>
        )
      ) : (
        // Each failure starts closed, also when the one before it was opened.
        <FailureLine key={alert.key} failure={alert} actions={alert.actions} />
      )}
    </Presence>
  );
}
