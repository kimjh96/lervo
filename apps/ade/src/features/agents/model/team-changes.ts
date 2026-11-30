// Keeps the shown team current when an agent, the CLI, or Lervo changes it (Lervo ADE agents,
// "The sidebar").
import { listsChangedIn } from "@lervo/session-host-contract";

import type { ApplicationCommands, SessionHost } from "../../../ports";
import { coalescedReload, useWorkspaceStore, visibleStatus } from "../../workspaces/model";
import { managesAgents } from "./decisions";
import { showProjectAgents } from "./listing";
import { useAgentStore } from "./store";

/** The project whose team shows, when the core answers agent commands. */
function shownProject(): string | null {
  return managesAgents(useWorkspaceStore.getState().advertisedCommands)
    ? useAgentStore.getState().projectId
    : null;
}

/**
 * Lists the shown project's agents again when something outside the app changes them.
 *
 * - **The session host says so.** The core watches the agent registry and the role sources, so a
 *   hire, a retirement, or a role change made with the CLI shows at once. On 2026-11-29 an agent
 *   hired with `lervo agent hire` showed only after the person switched projects and back. A
 *   change to another project's team is left alone: that team is asked for when it shows. Asks
 *   that arrive while a list loads are followed by one more list, never one per change.
 * - **A turn ends, or the conversations' list changes who is in it.** These hold for a session
 *   host or a core from before the watch. Every reload of the list is a new array, so the list
 *   counts as changed only when a conversation or a participant came or went.
 *
 * Returns the unsubscribe function.
 */
export function bindTeamChanges(
  commands: ApplicationCommands,
  host: Pick<SessionHost, "onMessage">,
): () => void {
  const told = coalescedReload(async () => {
    const projectId = shownProject();
    if (projectId !== null) await showProjectAgents(commands, projectId);
  });
  const unbind = [
    host.onMessage((message) => {
      const projectId = shownProject();
      if (projectId !== null && listsChangedIn(message, "agents", projectId)) told();
    }),
    useWorkspaceStore.subscribe((state, previous) => {
      const projectId = shownProject();
      if (projectId === null) return;
      const listed =
        state.loaded &&
        previous.loaded &&
        state.workspaces !== previous.workspaces &&
        membership(state.workspaces) !== membership(previous.workspaces);
      if (listed || turnEnded(state.statuses, previous.statuses))
        void showProjectAgents(commands, projectId);
    }),
  ];
  return () => {
    for (const each of unbind) each();
  };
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
