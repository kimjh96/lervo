// Reads which folders a removal left on disk, and words what it could not read. It is apart from
// what was left (`left-folders.ts`), so the first screen, which only asks whether there is any,
// loads without it.
import { type ApplicationCommands, failureCode, RequestFailure } from "../../../ports";
import {
  noteChecking,
  noteLeftFolders,
  noteUnreadFolders,
  type UnreadFolders,
  useLeftFolders,
} from "./left-folders";
import { useWorkspaceStore } from "./store";

const UNSUPPORTED = "command_unsupported";

/**
 * Asks the core which folders the removal of `workspaceId` left, for a removal whose answer names
 * none because it failed or was lost. When this read fails too, what was left is unknown, and the
 * interface says so.
 */
export async function readLeftFolders(
  commands: ApplicationCommands,
  workspaceId: string,
): Promise<void> {
  const unknown = (code: string) => noteUnreadFolders(workspaceId, code);
  if (useWorkspaceStore.getState().advertisedCommands?.includes("workspace.left") !== true) {
    unknown(UNSUPPORTED);
    return;
  }
  try {
    const { leftWorktrees } = await commands.run("workspace.left", { workspaceId });
    noteLeftFolders(workspaceId, leftWorktrees);
  } catch (failure) {
    const core = failure instanceof RequestFailure ? failure.parameters.coreCode : undefined;
    unknown(typeof core === "string" ? core : failureCode(failure));
  }
}

/**
 * The failures no second read can change: no record names the workspace or the folder of one of
 * its agents, or the core cannot say.
 */
const FINAL_FAILURES: ReadonlySet<string> = new Set([
  "workspace_not_found",
  "workspace_members_unknown",
  UNSUPPORTED,
]);

const readable = (unread: readonly UnreadFolders[]) =>
  unread.filter(({ code }) => !FINAL_FAILURES.has(code));

/** What the notice about unread folders shows: the code it names, and whether to offer a retry. */
export function unreadNotice(
  unread: readonly UnreadFolders[],
): { code: string; retries: boolean } | null {
  // A code that a retry can clear is named first, since the retry stands beside it.
  const [again] = readable(unread);
  const shown = again ?? unread[0];
  return shown === undefined ? null : { code: shown.code, retries: again !== undefined };
}

/** Reads again what a second read can still find. */
export async function checkLeftFoldersAgain(commands: ApplicationCommands): Promise<void> {
  const { unread, checking } = useLeftFolders.getState();
  if (checking) return;
  noteChecking(true);
  for (const { workspaceId } of readable(unread)) await readLeftFolders(commands, workspaceId);
  noteChecking(false);
}
