import { useWorkspaceStore } from "../../workspaces/model";
import { currentProject } from "./decisions";
import { useProjectStore } from "./store";

/**
 * Calls `changed` with the current project's ID now and whenever a list or a choice may have
 * changed it, or null while there is no project. Returns the stop function.
 */
export function watchCurrentProject(changed: (projectId: string | null) => void): () => void {
  const tell = () =>
    changed(
      currentProject(useWorkspaceStore.getState().repositories, useProjectStore.getState().selected)
        ?.projectId ?? null,
    );
  const unsubscribe = [
    useWorkspaceStore.subscribe((store, previous) => {
      if (store.repositories !== previous.repositories) tell();
    }),
    useProjectStore.subscribe((store, previous) => {
      if (store.selected !== previous.selected) tell();
    }),
  ];
  tell();
  return () => {
    for (const each of unsubscribe) each();
  };
}
