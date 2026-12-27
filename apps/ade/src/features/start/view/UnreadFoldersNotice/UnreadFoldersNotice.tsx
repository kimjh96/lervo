import { FormattedMessage, type MessageDescriptor, useIntl } from "react-intl";
import { Button, Presence, Waiting } from "@lervo/ui";

import { useApplicationCommands } from "../../../../ports";
import { checkLeftFoldersAgain, unreadNotice, useLeftFolders } from "../../../workspaces";
import styles from "../removal-notice.module.css";

/** The reasons a person can act on; any other code shows the generic text with the code. */
const reasons: Readonly<Record<string, MessageDescriptor>> = {
  worktrees_unreadable: { id: "start.unreadFolders.worktrees_unreadable" },
  workspace_members_unknown: { id: "start.unreadFolders.workspace_members_unknown" },
};

/**
 * After a removal that failed or whose answer was lost, when the core could not say either whether
 * it left folders on disk (Lervo ADE sessions, "Retiring a workspace"): that this is not known, and
 * why. Check again reads them once more; it is absent when no second read can answer.
 */
export function UnreadFoldersNotice() {
  const unread = useLeftFolders((state) => state.unread);
  const checking = useLeftFolders((state) => state.checking);
  const dismiss = useLeftFolders((state) => state.dismissUnread);
  const commands = useApplicationCommands();
  const intl = useIntl();
  const notice = unreadNotice(unread);
  const actions = checking ? "wait" : notice?.retries === true ? "offer" : "dismiss";
  return (
    <Presence>
      {/* motion: Coming and going */}
      {notice === null ? null : (
        <div className={styles.notice} role="status">
          <span className={styles.text}>
            <FormattedMessage
              {...(reasons[notice.code] ?? { id: "start.unreadFolders" })}
              values={{ code: notice.code }}
            />
          </span>
          {/* motion: Changing in place */}
          <Presence as="span" className={styles.slot} justify="end" contentKey={actions}>
            {actions === "wait" ? (
              <Waiting
                justify="end"
                label={intl.formatMessage({ id: "start.unreadFolders.checking" })}
              />
            ) : (
              <span className={styles.actions}>
                {/* motion: Changing in place */}
                {actions === "offer" ? (
                  <Button variant="quiet" onClick={() => void checkLeftFoldersAgain(commands)}>
                    <FormattedMessage id="start.unreadFolders.again" />
                  </Button>
                ) : null}
                <Button variant="quiet" onClick={() => dismiss(notice.code)}>
                  <FormattedMessage id="start.leftFolders.dismiss" />
                </Button>
              </span>
            )}
          </Presence>
        </div>
      )}
    </Presence>
  );
}
