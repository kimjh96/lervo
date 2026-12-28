import { type MouseEvent, type ReactNode, useRef, useState } from "react";
import { FormattedMessage, type MessageDescriptor, useIntl } from "react-intl";
import { Button, holdsFocus, Presence, Waiting } from "@lervo/ui";

import { failureCode, useApplicationCommands, useClipboard } from "../../../../ports";
import { type AddedHooks, projectName, useAddedHooks } from "../../../projects";
import { useWorkspaceStore } from "../../../workspaces";
import {
  hooksUndoRefusal,
  type HooksUndoRefusal,
  undoAddedHooks,
  useHooksUndo,
} from "../../model/hooks-undo";
import { InstalledDetails } from "../InstalledDetails/InstalledDetails";
import { NoticeActions } from "../NoticeActions/NoticeActions";
import { NotInstalledDetails } from "../NotInstalledDetails/NotInstalledDetails";
import { UndoneDetails } from "../UndoneDetails/UndoneDetails";
import styles from "./AddedHooksNotice.module.css";

/** Copies a command for the terminal and says so in its place, or why it could not beside it. */
function CopyCommand(props: { command: string; children: ReactNode }) {
  const clipboard = useClipboard();
  const [copied, setCopied] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const copy = () =>
    void clipboard.copy(props.command).then(
      () => {
        setFailure(null);
        setCopied(true);
      },
      (reason: unknown) => setFailure(failureCode(reason)),
    );
  return (
    <>
      <Presence as="span" dwell={false}>
        {/* motion: Coming and going */}
        {failure === null ? null : (
          <FormattedMessage id="start.addedHooks.copyFailed" values={{ code: failure }} />
        )}
      </Presence>
      <Button variant="quiet" onClick={copy}>
        {/* motion: Changing in place */}
        <Presence dwell={false} as="span" contentKey={copied ? "copied" : "copy"}>
          {copied ? <FormattedMessage id="start.addedHooks.copied" /> : props.children}
        </Presence>
      </Button>
    </>
  );
}

/** The sentence for each meaning of a refused undo. */
const REFUSED: Record<HooksUndoRefusal, MessageDescriptor> = {
  conflict: { id: "start.addedHooks.undoConflict" },
  finished: { id: "start.addedHooks.undoFinished" },
  impossible: { id: "start.addedHooks.undoImpossible" },
  retryable: { id: "start.addedHooks.undoFailed" },
};

/** The sentence that says what happened to the hooks, or why the undo did not. */
function Sentence(props: { added: AddedHooks; undone: boolean; failure: string | null }) {
  const { hooks, projectId } = props.added;
  // A project renamed while the notice shows is called by its new name.
  const listed = useWorkspaceStore((store) =>
    store.repositories.find((item) => item.projectId === projectId),
  );
  const name = listed === undefined ? props.added.name : projectName(listed);
  if (hooks.status === "not_installed")
    return (
      <FormattedMessage id="start.addedHooks.notInstalled" values={{ name, code: hooks.code }} />
    );
  if (props.undone) return <FormattedMessage id="start.addedHooks.undone" values={{ name }} />;
  if (props.failure !== null)
    return (
      <FormattedMessage
        {...REFUSED[hooksUndoRefusal(props.failure)]}
        values={{ code: props.failure }}
      />
    );
  return (
    <FormattedMessage
      id="start.addedHooks.installed"
      values={{
        name,
        count: hooks.changedPaths.length,
        committed: hooks.committedPaths.length === 0 ? "none" : "some",
      }}
    />
  );
}

/** What the person can do: undo here, or run a command when only the terminal can. */
function Offer(props: {
  added: AddedHooks;
  ownerRelease: string | null;
  failure: string | null;
  onUndo: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const undoes = useWorkspaceStore(
    (store) => store.advertisedCommands?.includes("project.hooks.undo") === true,
  );
  const { hooks } = props.added;
  if (hooks.status === "not_installed")
    // An older core's retry does not end the hold itself, and ending it twice changes nothing.
    return hooks.retry === null ? null : (
      <CopyCommand
        command={
          hooks.ownerRelease === null ? hooks.retry : `${hooks.ownerRelease} && ${hooks.retry}`
        }
      >
        <FormattedMessage id="start.addedHooks.copyAdd" />
      </CopyCommand>
    );
  if (props.ownerRelease !== null)
    return (
      <CopyCommand command={props.ownerRelease}>
        <FormattedMessage id="start.addedHooks.copyRelease" />
      </CopyCommand>
    );
  if (props.failure !== null && hooksUndoRefusal(props.failure) !== "retryable") return null;
  if (undoes && hooks.backupId !== null)
    return (
      <Button variant="quiet" onClick={props.onUndo}>
        <FormattedMessage id="start.addedHooks.undo" />
      </Button>
    );
  return hooks.undo === null ? null : (
    <CopyCommand command={hooks.undo}>
      <FormattedMessage id="start.addedHooks.copyUndo" />
    </CopyCommand>
  );
}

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
            <Sentence added={added} undone={undone} failure={failure} />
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
                <Offer added={added} ownerRelease={ownerRelease} failure={failure} onUndo={undo} />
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
