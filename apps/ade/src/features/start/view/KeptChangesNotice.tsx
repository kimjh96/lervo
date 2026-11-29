import { useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { useApplicationCommands, useClipboard, useListCache } from "../../../ports";
import { Button } from "../../../ui/Button";
import { Presence } from "../../../ui/Presence";
import { Waiting } from "../../../ui/Waiting";
import { restoreKeptChanges, useKeptChanges, useWorkspaceStore } from "../../workspaces";
import styles from "./KeptChangesNotice.module.css";

/**
 * After a workspace was removed with its changes (Lervo ADE sessions, "Retiring a workspace"): one
 * plain sentence that Lervo kept them, and Restore, which brings them back as a new workspace and
 * opens it (ADR-0671). A core without `workspace.restore` offers to copy the command that brings
 * them back instead, so the notice never shows a raw Git command. It stays until the person
 * dismisses it, restores, or removes another workspace.
 */
export function KeptChangesNotice() {
  const restore = useKeptChanges((state) => state.restore);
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
  return (
    <Presence>
      {/* motion: Coming and going */}
      {restore === null ? null : (
        <div className={styles.notice} role="status">
          <Presence className={styles.text} contentKey={failure === null ? "kept" : "failed"}>
            {failure === null ? (
              <FormattedMessage id="start.keptChanges" />
            ) : (
              <FormattedMessage id="start.keptChanges.failed" values={{ code: failure }} />
            )}
          </Presence>
          <span className={styles.actions}>
            {/* motion: Changing in place */}
            {restores ? (
              <Presence as="span" contentKey={restoring ? "wait" : "restore"}>
                {restoring ? (
                  <Waiting label={intl.formatMessage({ id: "start.keptChanges.restoring" })} />
                ) : (
                  <Button variant="quiet" onClick={() => void restoreKeptChanges(commands, lists)}>
                    <FormattedMessage id="start.keptChanges.restore" />
                  </Button>
                )}
              </Presence>
            ) : (
              <Button variant="quiet" onClick={() => copy(restore)}>
                <Presence as="span" contentKey={copied ? "copied" : "copy"}>
                  {copied
                    ? intl.formatMessage({ id: "start.keptChanges.copied" })
                    : intl.formatMessage({ id: "start.keptChanges.copy" })}
                </Presence>
              </Button>
            )}
            <Button variant="quiet" onClick={dismiss} disabled={restoring}>
              <FormattedMessage id="start.keptChanges.dismiss" />
            </Button>
          </span>
        </div>
      )}
    </Presence>
  );
}
