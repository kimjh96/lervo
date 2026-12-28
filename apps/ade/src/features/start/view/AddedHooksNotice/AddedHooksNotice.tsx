import { type MouseEvent, useRef } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { Button, holdsFocus, Presence, Waiting } from "@lervo/ui";

import { useApplicationCommands } from "../../../../ports";
import { useAddedHooks } from "../../../projects";
import { useWorkspaceStore } from "../../../workspaces";
import { undoAddedHooks, useHooksUndo } from "../../model/hooks-undo";
import { InstalledDetails } from "../InstalledDetails/InstalledDetails";
import { NoticeActions } from "../NoticeActions/NoticeActions";
import { NotInstalledDetails } from "../NotInstalledDetails/NotInstalledDetails";
import { UndoneDetails } from "../UndoneDetails/UndoneDetails";
import styles from "./AddedHooksNotice.module.css";
import { AddedHooksSentence } from "../AddedHooksSentence/AddedHooksSentence";
import { AddedHooksOffer } from "../AddedHooksOffer/AddedHooksOffer";

/**
 * After a project was added (Lervo ADE projects, "Adding a project"): the provider files Lervo
 * changed, with Undo, or the code and the reason it changed none. It stays until the person
 * dismisses it or adds another project. While the core undoes, the actions give way to the wait
 * (ADE design patterns, "Waiting"); a refusal takes the sentence's place with the core's code.
 */
export function AddedHooksNotice() {
  const intl = useIntl();
  const { added, dismiss } = useAddedHooks();
  const { undoing, ownerRelease, failure } = useHooksUndo(added);
  const undone = ownerRelease !== null;
  const commands = useApplicationCommands();
  const heldRef = useRef(false);
  const undo = (event: MouseEvent<HTMLButtonElement>) => {
    heldRef.current = holdsFocus(event.currentTarget);
    void undoAddedHooks(commands);
  };
  // Nothing takes the notice's place, so the focus it held goes to the instruction above it.
  const close = (event: MouseEvent<HTMLButtonElement>) => {
    const focused = holdsFocus(event.currentTarget);
    dismiss();
    if (focused) useWorkspaceStore.getState().newWork();
  };
  const phase = undone ? "undone" : (failure ?? "told");
  return (
    <Presence>
      {/* motion: Coming and going */}
      {added === null ? null : (
        <div className={styles.notice} role="status">
          <Presence className={styles.text} contentKey={`${added.projectId} ${phase}`}>
            <AddedHooksSentence added={added} undone={undone} failure={failure} />
          </Presence>
          {/* motion: Changing in place */}
          <Presence
            as="span"
            className={styles.slot}
            justify="end"
            contentKey={undoing ? "wait" : `${added.projectId} ${phase}`}
          >
            {undoing ? (
              <Waiting
                justify="end"
                label={intl.formatMessage({ id: "start.addedHooks.undoing" })}
              />
            ) : (
              <NoticeActions heldRef={heldRef}>
                {/* motion: Changing in place */}
                <AddedHooksOffer
                  added={added}
                  ownerRelease={ownerRelease}
                  failure={failure}
                  onUndo={undo}
                />
                <Button variant="quiet" onClick={close}>
                  <FormattedMessage id="start.addedHooks.dismiss" />
                </Button>
              </NoticeActions>
            )}
          </Presence>
          {/* motion: Changing in place */}
          <Presence
            className={styles.more}
            contentKey={`${added.projectId} ${undone ? "undone" : "told"}`}
          >
            {added.hooks.status === "not_installed" ? (
              <NotInstalledDetails root={added.root} hooks={added.hooks} />
            ) : undone ? (
              <UndoneDetails root={added.root} hooks={added.hooks} />
            ) : (
              <InstalledDetails root={added.root} hooks={added.hooks} />
            )}
          </Presence>
        </div>
      )}
    </Presence>
  );
}
