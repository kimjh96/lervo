/**
 * The `notice` `lists_changed` (session-host protocol, "Lists that change outside the
 * interface"): a list the interface shows may differ from the one it loaded, because the CLI,
 * another session, or Lervo itself changed it. The session host sends it to each `sessions.watch`
 * connection, and the interface loads the named list again. It travels as a notice, which an
 * older interface ignores; a new message kind would end that interface's connection.
 */
import type { HostMessage } from "./messages.js";

/**
 * The lists a core watches and the notice names: `workspaces` is the conversations and the
 * projects, and `agents` is a project's agents with the roles it can hire.
 */
export const watchedListNames = ["workspaces", "agents"] as const;
export type WatchedListName = (typeof watchedListNames)[number];

/**
 * Whether `message` says that `list` may have changed. For `agents`, a notice that names another
 * project than `projectId` says nothing about it; one that names none speaks of every project.
 */
export function listsChangedIn(
  message: HostMessage,
  list: WatchedListName,
  projectId?: string,
): boolean {
  if (message.kind !== "notice" || message.code !== "lists_changed") return false;
  const named = message.parameters.projectId;
  return (
    message.parameters.list === list &&
    (named === undefined || projectId === undefined || named === projectId)
  );
}
