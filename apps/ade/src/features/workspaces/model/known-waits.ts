// What agents wait for while a core that just started has not read it (Lervo ADE agents, "The
// sidebar"): the app goes on showing what it knew, each wait until the time it ends by at the latest.
import { useWorkspaceStore } from "./store";
import type { Workspace } from "./types";

/** The longest a timer is set for: a browser runs one past 2^31 ms at once. */
const LONGEST_TIMER_MS = 86_400_000;

/**
 * The conversations as the core lists them, with the waits the app `knew` for the sessions whose
 * records the core has not read yet: its answer alone would show agents whose commands run at rest.
 * It says when it has read them. Until then nobody says that a wait ended, so one past its time,
 * which no wait outlives, is over.
 */
export function withKnownWaits(
  listed: readonly Workspace[],
  knew: readonly Workspace[],
): Workspace[] {
  return listed.map((workspace) => {
    if (!workspace.sessions?.some(({ waitsUnread }) => waitsUnread)) return workspace;
    const known = knew.find(({ workspaceId }) => workspaceId === workspace.workspaceId)?.sessions;
    return {
      ...workspace,
      sessions: workspace.sessions.map((session) => {
        const waits = known
          ?.find(({ agentId }) => agentId === session.agentId)
          ?.waits?.filter(({ until }) => Date.parse(until) > Date.now());
        return session.waitsUnread ? { ...session, waits: waits ?? [] } : session;
      }),
    };
  });
}

/** Takes each known wait off the list as its time passes. Returns the function that stops it. */
export function endKnownWaits(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const follow = () => {
    clearTimeout(timer);
    const ends = useWorkspaceStore
      .getState()
      .workspaces.flatMap(({ sessions }) => sessions ?? [])
      .flatMap(({ waits, waitsUnread }) => (waitsUnread && waits) || [])
      .map(({ until }) => Date.parse(until) - Date.now());
    if (ends.length === 0) return;
    timer = setTimeout(
      () =>
        useWorkspaceStore.setState(({ workspaces }) => ({
          workspaces: withKnownWaits(workspaces, workspaces),
        })),
      Math.min(...ends, LONGEST_TIMER_MS),
    );
  };
  const unsubscribe = useWorkspaceStore.subscribe((state, before) => {
    if (state.workspaces !== before.workspaces) follow();
  });
  follow();
  return () => {
    unsubscribe();
    clearTimeout(timer);
  };
}
