import { FormattedMessage, type MessageDescriptor } from "react-intl";

import { type AddedHooks, projectName } from "../../../projects";
import { useWorkspaceStore } from "../../../workspaces";
import { hooksUndoRefusal, type HooksUndoRefusal } from "../../model/hooks-undo";

/** The sentence for each meaning of a refused undo. */
const REFUSED: Record<HooksUndoRefusal, MessageDescriptor> = {
  conflict: { id: "start.addedHooks.undoConflict" },
  finished: { id: "start.addedHooks.undoFinished" },
  impossible: { id: "start.addedHooks.undoImpossible" },
  retryable: { id: "start.addedHooks.undoFailed" },
};

/** The sentence that says what happened to the hooks, or why the undo did not. */
export function AddedHooksSentence(props: {
  added: AddedHooks;
  undone: boolean;
  failure: string | null;
}) {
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
