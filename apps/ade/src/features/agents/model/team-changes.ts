// Keeps the shown team current when an agent, the CLI, or Lervo changes it (Lervo ADE agents,
// "The sidebar").
import { listsChangedIn } from "@lervo/session-host-contract";

import type { ApplicationCommands, SessionHost } from "../../../ports";
import { coalescedReload, useWorkspaceStore, visibleStatus } from "../../workspaces/model";
import { managesAgents, workingAgents } from "./decisions";
import { showProjectAgents } from "./listing";
import { useAgentStore } from "./store";

/**
 * The project whose team shows, or is asked for, when the core answers agent commands. A project
 * switch asks for the next project's list while the shown list is still the last project's; a list
 * asked again for the shown project then became the latest ask and kept the last project's team
 * under the next project's conversations, unnamed and without marks, until the next switch
 * (2026-12-02).
 */
function shownProject(): string | null {
  if (!managesAgents(useWorkspaceStore.getState().advertisedCommands)) return null;
  const { asked, projectId } = useAgentStore.getState();
  return asked ?? projectId;
}

/** The agents at work in `projectId`'s conversations that its shown list does not name. */
function unnamedWorking(projectId: string): string[] {
  const team = useAgentStore.getState();
  if (team.projectId !== projectId || !team.loaded) return [];
  const known = new Set(team.agents.map((agent) => agent.agentId));
  const { workspaces, statuses } = useWorkspaceStore.getState();
  return workspaces
    .filter((workspace) => workspace.projectId === projectId)
    .flatMap((workspace) => workingAgents(workspace, statuses))
    .filter((agentId) => !known.has(agentId));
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
 * - **An agent works that the shown list does not name.** Its conversation's row would show no
 *   mark for it and the working line no name. Each such agent is asked for once per project, so
 *   one the list never names, such as a retired agent, never asks again.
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
  let sought = { projectId: null as string | null, agents: new Set<string>() };
  const seekUnnamed = () => {
    const projectId = shownProject();
    if (projectId === null) return;
    if (sought.projectId !== projectId) sought = { projectId, agents: new Set() };
    const unnamed = unnamedWorking(projectId).filter((agentId) => !sought.agents.has(agentId));
    if (unnamed.length === 0) return;
    for (const agentId of unnamed) sought.agents.add(agentId);
    told();
  };
  const unbind = [
    useAgentStore.subscribe(seekUnnamed),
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
      else seekUnnamed();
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
