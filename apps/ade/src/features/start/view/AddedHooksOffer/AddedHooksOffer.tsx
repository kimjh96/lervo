import type { MouseEvent } from "react";
import { FormattedMessage } from "react-intl";
import { Button } from "@lervo/ui";

import type { AddedHooks } from "../../../projects";
import { useWorkspaceStore } from "../../../workspaces";
import { hooksUndoRefusal } from "../../model/hooks-undo";
import { CopyCommand } from "../CopyCommand/CopyCommand";

/** What the person can do: undo here, or run a command when only the terminal can. */
export function AddedHooksOffer(props: {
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
