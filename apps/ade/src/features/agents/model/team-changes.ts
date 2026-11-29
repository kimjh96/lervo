// Keeps the shown team current when an agent changes it (Lervo ADE agents, "The sidebar").
import type { ApplicationCommands } from "../../../ports";
import { useWorkspaceStore, visibleStatus } from "../../workspaces/model";
import { managesAgents } from "./decisions";
import { showProjectAgents } from "./listing";
import { useAgentStore } from "./store";

/**
 * Lists the shown project's agents again when a turn ends, or when the conversations' list
 * changes who is in it. An agent changes the team from its own session, as `lervo agent hire`
 * does, and the core tells the ADE nothing, so the sidebar kept the old team until the person
 * switched projects and back (2026-11-29). A turn's end is when its hire or role change is done,
 * and a new conversation or a joined agent arrives with a new list. Every reload of the list is a
 * new array, so the list counts as changed only when a conversation or a participant came or went.
 * Returns the unsubscribe function.
 */
export function bindTeamChanges(commands: ApplicationCommands): () => void {
  return useWorkspaceStore.subscribe((state, previous) => {
    const projectId = useAgentStore.getState().projectId;
    if (projectId === null || !managesAgents(state.advertisedCommands)) return;
    const listed =
      state.loaded &&
      previous.loaded &&
      state.workspaces !== previous.workspaces &&
      membership(state.workspaces) !== membership(previous.workspaces);
    if (listed || turnEnded(state.statuses, previous.statuses))
      void showProjectAgents(commands, projectId);
  });
}

type WorkspaceState = ReturnType<typeof useWorkspaceStore.getState>;
type Statuses = WorkspaceState["statuses"];

/** Who is in which conversation, in an order the list's own order does not change. */
function membership(workspaces: WorkspaceState["workspaces"]): string {
  return workspaces
    .map((workspace) => `${workspace.workspaceId}=${(workspace.participants ?? []).join(",")}`)
    .sort()
    .join(" ");
}

function turnEnded(next: Statuses, previous: Statuses): boolean {
  if (next === previous) return false;
  return Object.entries(previous).some(
    ([sessionId, status]) =>
      visibleStatus(status) === "working" && visibleStatus(next[sessionId]) !== "working",
  );
}
