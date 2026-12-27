import { type ApplicationCommands, failureCode, RequestFailure } from "../../../ports";
import { LEFT_READ_UNSUPPORTED, readable, useLeftFolders } from "./left-folders";
import { useWorkspaceStore } from "./store";

/** Adds the folders the removal of `workspaceId` left; one that is already named is named once. */
export function noteLeftFolders(workspaceId: string, left: readonly { path: string }[]): void {
  useLeftFolders.setState(({ paths, unread }) => ({
    paths: left.length === 0 ? paths : [...new Set([...paths, ...left.map(({ path }) => path)])],
    unread: unread.filter((removal) => removal.workspaceId !== workspaceId),
  }));
}

/**
 * Asks the core which folders the removal of `workspaceId` left, for a removal whose answer names
 * none because it failed or was lost. When this read fails too, what was left is unknown, and the
 * interface says so.
 */
export async function readLeftFolders(
  commands: ApplicationCommands,
  workspaceId: string,
): Promise<void> {
  const unknown = (code: string) =>
    useLeftFolders.setState(({ unread }) => ({
      unread: [
        ...unread.filter((removal) => removal.workspaceId !== workspaceId),
        { workspaceId, code },
      ],
    }));
  if (useWorkspaceStore.getState().advertisedCommands?.includes("workspace.left") !== true) {
    unknown(LEFT_READ_UNSUPPORTED);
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

/** Reads again what a second read can still find. */
export async function checkLeftFoldersAgain(commands: ApplicationCommands): Promise<void> {
  const { unread, checking } = useLeftFolders.getState();
  if (checking) return;
  useLeftFolders.setState({ checking: true });
  for (const { workspaceId } of readable(unread)) await readLeftFolders(commands, workspaceId);
  useLeftFolders.setState({ checking: false });
}
