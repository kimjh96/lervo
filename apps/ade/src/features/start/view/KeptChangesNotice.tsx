import { useState } from "react";
import { FormattedMessage, type MessageDescriptor, useIntl } from "react-intl";

import { useApplicationCommands, useClipboard, useListCache } from "../../../ports";
import { Button } from "../../../ui/Button";
import { Presence } from "../../../ui/Presence";
import { Waiting } from "../../../ui/Waiting";
import {
  type KeptSentence,
  keptNotice,
  restoreKeptChanges,
  restoreRetryable,
  useKeptChanges,
  useWorkspaceStore,
} from "../../workspaces";
import styles from "./KeptChangesNotice.module.css";

/** Each sentence the notice says; a refusal names the core's code. */
const sentences: Readonly<Record<KeptSentence, MessageDescriptor>> = {
  kept: { id: "start.keptChanges" },
  maybe: { id: "start.keptChanges.maybe" },
  none: { id: "start.keptChanges.none" },
  missing: { id: "start.keptChanges.missing" },
  notRetired: { id: "start.keptChanges.notRetired" },
  failed: { id: "start.keptChanges.failed" },
};

/**
 * After a workspace was removed with its changes (Lervo ADE sessions, "Retiring a workspace"): one
 * plain sentence that Lervo kept them, and Restore, which brings them back as a new workspace and
 * opens it (ADR-0671). A core without `workspace.restore` offers to copy the command that brings
 * them back instead, so the notice never shows a raw Git command. It stays until the person
 * dismisses it, restores, or removes another workspace.
 *
 * While the core restores, the whole actions slot gives way to the wait (ADE design patterns,
 * "Waiting"), so no disabled Dismiss stays beside it. A refusal replaces the kept sentence on the
 * same line and brings the actions back: Restore and Dismiss when trying again can work, only
 * Dismiss when it cannot ("Failures").
 */
export function KeptChangesNotice() {
  const restore = useKeptChanges((state) => state.restore);
  const uncertain = useKeptChanges((state) => state.uncertain);
  const restoring = useKeptChanges((state) => state.restoring);
  const failure = useKeptChanges((state) => state.failure);
  const dismiss = useKeptChanges((state) => state.dismiss);
  const restores = useWorkspaceStore(
    (store) => store.advertisedCommands?.includes("workspace.restore") === true,
  );
  const intl = useIntl();
  const commands = useApplicationCommands();
  const lists = useListCache();
  const clipboard = useClipboard();
  const [copied, setCopied] = useState(false);
  const copy = (text: string) =>
    void clipboard.copy(text).then(
      () => setCopied(true),
      () => undefined,
    );
  const notice = keptNotice({ restore, uncertain, failure });
  const retryable = failure === null || restoreRetryable(failure);
  const actions = restoring ? "wait" : retryable ? "offer" : "dismiss";
  return (
    <Presence>
      {/* motion: Coming and going */}
      {notice === null ? null : (
        <div className={styles.notice} role="status">
          <Presence className={styles.text} contentKey={notice.sentence}>
            <FormattedMessage {...sentences[notice.sentence]} values={{ code: failure }} />
          </Presence>
          {/* motion: Changing in place */}
          <Presence as="span" className={styles.slot} justify="end" contentKey={actions}>
            {actions === "wait" ? (
              <Waiting
                justify="end"
                label={intl.formatMessage({ id: "start.keptChanges.restoring" })}
              />
            ) : (
              <span className={styles.actions}>
                {/* motion: Changing in place */}
                {actions === "dismiss" ? null : restores ? (
                  <Button variant="quiet" onClick={() => void restoreKeptChanges(commands, lists)}>
                    <FormattedMessage id="start.keptChanges.restore" />
                  </Button>
                ) : !notice.copies || restore === null ? null : (
                  <Button variant="quiet" onClick={() => copy(restore)}>
                    <Presence dwell={false} as="span" contentKey={copied ? "copied" : "copy"}>
                      {copied
                        ? intl.formatMessage({ id: "start.keptChanges.copied" })
                        : intl.formatMessage({ id: "start.keptChanges.copy" })}
                    </Presence>
                  </Button>
                )}
                <Button variant="quiet" onClick={dismiss}>
                  <FormattedMessage id="start.keptChanges.dismiss" />
                </Button>
              </span>
            )}
          </Presence>
        </div>
      )}
    </Presence>
  );
}
