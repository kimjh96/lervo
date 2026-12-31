import {
  type HostMessage,
  listsChangedIn,
  type RepositoryListResult,
  type WorkspaceListResult,
} from "@lervo/session-host-contract";

import {
  type ApplicationCommands,
  failureCode,
  type ListCache,
  type Notifier,
  type SessionHost,
} from "../../../ports";
import { forgetArrivals, withoutArrivals } from "./arrivals";
import {
  arrivals,
  type NotificationKind,
  notificationFor,
  runsInBackground,
  sessionsOf,
  visibleStatus,
} from "./decisions";
import { coalescedReload } from "./reloading";
import { useWorkspaceStore } from "./store";
import type { Workspace } from "./types";

/** Formats a notification from the catalog. */
export type NotificationText = (
  kind: NotificationKind,
  title: string,
) => { title: string; body: string };

/**
 * Shows the lists kept from the last launch until the core answers, so the start screen renders
 * at once (ADE performance, "Processes, protocol, and startup"). Lists the core already answered
 * stay.
 */
export function restoreWorkspaces(cache: ListCache): void {
  if (useWorkspaceStore.getState().loaded) return;
  const kept = cache.load();
  if (kept === null) return;
  useWorkspaceStore.setState({
    workspaces: kept.workspaces,
    repositories: kept.repositories,
    cached: true,
  });
}

/**
 * Reloads the workspace and repository lists from the core and keeps them for the next launch.
 * A failure keeps the last lists and records its code, so an unreachable core never looks like an
 * empty one.
 */
export async function reloadWorkspaces(
  commands: ApplicationCommands,
  cache?: ListCache,
): Promise<void> {
  let workspaces: WorkspaceListResult;
  let repositories: RepositoryListResult;
  try {
    [workspaces, repositories] = await Promise.all([
      commands.run("workspace.list"),
      commands.run("repository.list"),
    ]);
  } catch (failure) {
    useWorkspaceStore.setState({
      listFailure: failureCode(failure),
    });
    throw failure;
  }
  const store = useWorkspaceStore.getState();
  const next = withKnownWaits(workspaces.workspaces, store.workspaces);
  // Workspaces new since the kept lists appeared while the app was closed, so none arrives.
  const arrived = arrivals(store.loaded ? store.workspaces : null, next);
  cache?.save({ workspaces: next.map(withoutWaits), repositories: repositories.repositories });
  useWorkspaceStore.setState({
    workspaces: next,
    repositories: repositories.repositories,
    loaded: true,
    cached: false,
    listFailure: null,
    advertisedCommands: workspaces.commands ?? [],
    // Only listed workspaces can animate, so the set stays within the list's size.
    arrived: new Set(
      [...store.arrived, ...arrived].filter((workspaceId) =>
        next.some((workspace) => workspace.workspaceId === workspaceId),
      ),
    ),
  });
  // A row shows its arrival when it mounts, so once that has played the workspace counts as loaded:
  // switching projects and back mounts its row again without a second arrival.
  forgetArrivals([...arrived], (done) =>
    useWorkspaceStore.setState((state) => ({ arrived: withoutArrivals(state.arrived, done) })),
  );
}

/**
 * A conversation as the next launch may show it before the core answers: what an agent waited for
 * or ran when the app closed may be over by then, so the kept list says nothing of it.
 */
const withoutWaits = (workspace: Workspace): Workspace =>
  workspace.sessions === undefined
    ? workspace
    : {
        ...workspace,
        sessions: workspace.sessions.map(({ waits: _over, waitsUnread: _asked, ...rest }) => rest),
      };

/**
 * The conversations as the core lists them, with the waits the app `knew` for the sessions whose
 * records the core has not read yet: a core that just started does not know them, and its answer
 * would show agents whose commands run at rest until it does. It says when it has read them.
 */
function withKnownWaits(listed: readonly Workspace[], knew: readonly Workspace[]): Workspace[] {
  return listed.map((workspace) => {
    if (!workspace.sessions?.some(({ waitsUnread }) => waitsUnread)) return workspace;
    const known = knew.find(({ workspaceId }) => workspaceId === workspace.workspaceId)?.sessions;
    return {
      ...workspace,
      sessions: workspace.sessions.map((session) => {
        const waits = known?.find(({ agentId }) => agentId === session.agentId)?.waits;
        return session.waitsUnread && waits !== undefined ? { ...session, waits } : session;
      }),
    };
  });
}

/**
 * Keeps the workspace store current. On each connection it loads the lists and watches every
 * session's status. It loads the lists again when the session host says they changed outside the
 * app, as when the CLI retires a conversation or the core answers again after a failed load, and
 * when a session's status shows that they did. Every load goes through one reload, so a burst of
 * changes costs two loads. It notifies when a session that the user is not looking at needs them
 * or finishes. Returns the unsubscribe function.
 */
export function bindWorkspaces(input: {
  client: SessionHost;
  commands: ApplicationCommands;
  lists: ListCache;
  notifier: Notifier;
  text: NotificationText;
  isFocused: () => boolean;
}): () => void {
  const { client, commands } = input;
  // The list shows a reload failure itself.
  const reload = coalescedReload(() => reloadWorkspaces(commands, input.lists));
  // Both run again on the next connection; a watch the connection cannot carry ends with it.
  const connected = () => {
    void client.send({ kind: "sessions.watch" }).catch(() => undefined);
    reload();
  };
  const unsubscribeState = client.onState((state) => {
    if (state === "connected") connected();
  });
  if (client.connection === "connected") connected();
  const unsubscribeMessages = client.onMessage((message) => {
    if (listsChangedIn(message, "workspaces")) reload();
    status(message, { ...input, reload });
  });
  return () => {
    unsubscribeState();
    unsubscribeMessages();
  };
}

function status(
  message: HostMessage,
  input: {
    reload: () => void;
    notifier: Notifier;
    text: NotificationText;
    isFocused: () => boolean;
  },
): void {
  if (message.kind !== "session.status") return;
  const store = useWorkspaceStore.getState();
  const next = message.status;
  const previous = store.statuses[message.sessionId];
  useWorkspaceStore.setState({
    statuses: { ...store.statuses, [message.sessionId]: next },
    activities: keyedAfter(store.activities, message.sessionId, message.activity),
    backgrounds: keyedAfter(
      store.backgrounds,
      message.sessionId,
      runsInBackground(message.background) ? message.background : undefined,
    ),
  });
  // A session the list does not know, such as an agent's that joined a conversation or one in a
  // conversation an agent started, refreshes the list once, which then names it.
  const known = store.workspaces.some(
    (item) =>
      item.sessionId === message.sessionId ||
      item.sessions?.some((member) => member.sessionId === message.sessionId),
  );
  if (!known && previous === undefined) input.reload();
  // A sub-conversation's turn that ended may have declared its work done, which the next list
  // names, so the sub-conversation can close (ADR-0666).
  const sub = store.workspaces.find(
    (item) =>
      item.parentWorkspaceId !== undefined &&
      sessionsOf(item).some((session) => session.sessionId === message.sessionId),
  );
  if (sub !== undefined && visibleStatus(previous) === "working" && visibleStatus(next) === null)
    input.reload();
  const workspace = store.workspaces.find((item) => item.sessionId === message.sessionId);
  if (workspace === undefined) return;
  const watched = input.isFocused() && store.selected === workspace.workspaceId;
  const kind = notificationFor(previous, next, watched);
  if (kind === null) return;
  const text = input.text(kind, workspace.title ?? workspace.branch);
  input.notifier.notify(text.title, text.body);
}

/**
 * A session's entry after its status: what the status carries, or none when it carries none, so a
 * resting session never shows its last activity and a session whose work ended shows none. An
 * unchanged record stays the same object, so nothing that reads it renders again.
 */
function keyedAfter<Value>(
  record: Readonly<Record<string, Value>>,
  sessionId: string,
  value: Value | undefined,
): Readonly<Record<string, Value>> {
  if (value === undefined) {
    if (!Object.hasOwn(record, sessionId)) return record;
    const { [sessionId]: _cleared, ...rest } = record;
    return rest;
  }
  return JSON.stringify(record[sessionId]) === JSON.stringify(value)
    ? record
    : { ...record, [sessionId]: value };
}
