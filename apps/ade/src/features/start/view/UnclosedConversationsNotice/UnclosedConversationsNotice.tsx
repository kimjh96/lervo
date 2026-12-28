import { FormattedMessage } from "react-intl";
import { Button, Presence } from "@lervo/ui";

import { unclosedNotice, useUnclosed, useWorkspaceStore } from "../../../workspaces";
import styles from "../removal-notice.module.css";

/**
 * After Lervo could not close finished sub-conversations by itself, for a reason the core never
 * heard of (Lervo ADE rooms, "Closing"): which stay open, and why. It offers no retry: Lervo
 * tries again by itself when it next starts.
 */
export function UnclosedConversationsNotice() {
  const failures = useUnclosed((state) => state.failures);
  const dismiss = useUnclosed((state) => state.dismiss);
  const workspaces = useWorkspaceStore((state) => state.workspaces);
  const notice = unclosedNotice(failures, workspaces);
  const [first] = notice?.workspaces ?? [];
  return (
    <Presence>
      {/* motion: Coming and going */}
      {notice === null || first === undefined ? null : (
        <div className={styles.notice} role="status">
          <span className={styles.text}>
            <FormattedMessage
              id="start.unclosedConversations"
              values={{
                code: notice.code,
                count: notice.workspaces.length,
                title: first.title ?? first.branch,
              }}
            />
          </span>
          <span className={styles.actions}>
            <Button variant="quiet" onClick={() => dismiss(notice.code)}>
              <FormattedMessage id="start.leftFolders.dismiss" />
            </Button>
          </span>
        </div>
      )}
    </Presence>
  );
}
