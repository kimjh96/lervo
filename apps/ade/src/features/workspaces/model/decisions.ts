import type { SessionBackground, SessionStatus, Workspace } from "./types";

/**
 * Workspace rows grouped by repository, repositories by name. Each group keeps the list's order,
 * pinned first and then latest activity first, in which opening a conversation never moves it
 * (Lervo ADE core link).
 */
export function groupByRepository<T>(
  rows: readonly T[],
  repositoryOf: (row: T) => string,
): { repositoryName: string; items: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(repositoryOf(row)) ?? [];
    group.push(row);
    groups.set(repositoryOf(row), group);
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([repositoryName, items]) => ({ repositoryName, items }));
}

/**
 * The workspaces that arrived with a reload: those absent from the previous list. The first load
 * brings history, not arrivals, so nothing arrives then (ADE motion, "Live changes move").
 */
export function arrivals(
  previous: readonly Workspace[] | null,
  next: readonly Workspace[],
): ReadonlySet<string> {
  if (previous === null) return new Set();
  const known = new Set(previous.map((workspace) => workspace.workspaceId));
  return new Set(
    next.map((workspace) => workspace.workspaceId).filter((workspaceId) => !known.has(workspaceId)),
  );
}

/** A status that shows on a workspace: only working and needs-you have a color. */
export type VisibleStatus = "working" | "needsYou";

/** The status a workspace shows (visual language, "Color"), if any. */
export function visibleStatus(status: SessionStatus | undefined): VisibleStatus | null {
  if (status === "working" || status === "starting") return "working";
  if (status === "needs_user") return "needsYou";
  return null;
}

/**
 * Whether an agent's turn runs in the session, as its last status says. One that asks the owner for
 * permission or an answer is in its turn still, and goes on with it once the owner answers.
 */
export function runsTurn(status: SessionStatus | undefined): boolean {
  return visibleStatus(status) !== null;
}

/**
 * Whether a session's provider still runs work its agent left: one or more tasks. The sidebar row,
 * the agent list, and the conversation's status line all ask this, so they never disagree on who
 * works in the background (Lervo ADE agents, "The sidebar").
 */
export function runsInBackground(
  background: SessionBackground | undefined,
): background is SessionBackground {
  return background !== undefined && background.tasks.length > 0;
}

/** A conversation's sessions with their agents: every participant's, or the lead's alone. */
export function sessionsOf(
  workspace: Workspace,
): readonly { readonly agentId: string | undefined; readonly sessionId: string }[] {
  // An older core names only the lead's session.
  return workspace.sessions ?? [{ agentId: workspace.agentId, sessionId: workspace.sessionId }];
}

/**
 * The status a conversation shows, from every agent's session in it: it needs the owner when any
 * of them does, and works when any works, so an agent that joined shows its work as the lead's does.
 */
export function workspaceStatus(
  workspace: Workspace,
  statuses: Readonly<Record<string, SessionStatus | undefined>>,
): VisibleStatus | null {
  let shown: VisibleStatus | null = null;
  for (const session of sessionsOf(workspace)) {
    const status = visibleStatus(statuses[session.sessionId]);
    if (status === "needsYou") return status;
    if (status === "working") shown = status;
  }
  return shown;
}

/**
 * The sub-conversations ready to close (ADR-0700): all their work has ended, none of their sessions
 * works or waits on the person, and the person is not reading them.
 */
export function finishedSubConversations(
  workspaces: readonly Workspace[],
  statuses: Readonly<Record<string, Parameters<typeof visibleStatus>[0]>>,
  selected: string | null,
): Workspace[] {
  return workspaces.filter(
    (workspace) =>
      workspace.parentWorkspaceId !== undefined &&
      workspace.doneAt !== undefined &&
      workspace.workspaceId !== selected &&
      sessionsOf(workspace).every((session) => visibleStatus(statuses[session.sessionId]) === null),
  );
}

/**
 * How many sessions of the listed conversations run a turn now, as their last statuses say: the
 * turns a restart of the session host would stop. A status the list no longer names, such as one
 * left from before a reconnect, counts nothing (Orin, #1027).
 */
export function turnsRunning(
  workspaces: readonly Workspace[],
  statuses: Readonly<Record<string, SessionStatus | undefined>>,
): number {
  const sessions = new Set(
    workspaces.flatMap((workspace) => sessionsOf(workspace).map(({ sessionId }) => sessionId)),
  );
  let count = 0;
  for (const sessionId of sessions) if (runsTurn(statuses[sessionId])) count += 1;
  return count;
}

/** Whether the session host runs the session, as its last status says; no status counts as not. */
export function isRunning(status: SessionStatus | undefined): boolean {
  return status !== undefined && status !== "ended";
}

export type NotificationKind = "needsYou" | "finished";

/**
 * Whether a status change deserves a desktop notification: the agent needs the user, or it
 * finished its turn. Nothing notifies while the user looks at that workspace.
 */
export function notificationFor(
  previous: SessionStatus | undefined,
  next: SessionStatus,
  watched: boolean,
): NotificationKind | null {
  if (watched || previous === next || previous === undefined) return null;
  if (next === "needs_user") return "needsYou";
  if (previous === "working" && next === "idle") return "finished";
  return null;
}

/**
 * Whether the sidebar waits for the first lists: the session host is connected, so the footer
 * names no wait or failure of its own, yet the core has sent no lists, none are kept from the last
 * launch, and no reload failed, whose code shows instead.
 */
export function awaitsFirstLists(
  lists: {
    readonly loaded: boolean;
    readonly cached: boolean;
    readonly listFailure: string | null;
  },
  connected: boolean,
): boolean {
  return connected && !lists.loaded && !lists.cached && lists.listFailure === null;
}
