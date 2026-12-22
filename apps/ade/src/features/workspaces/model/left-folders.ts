import { create } from "zustand";

import { type ApplicationCommands, failureCode, RequestFailure } from "../../../ports";
import { useWorkspaceStore } from "./store";

/** A removal whose left folders could not be read, and why: the core's code or the transport's. */
interface UnreadFolders {
  readonly workspaceId: string;
  readonly code: string;
}

/**
 * The folders removals left on disk because they stand where Lervo makes no worktree (ADR-0884),
 * by path, oldest first. The start screen shows them until the person dismisses them. Any removal
 * adds to them, also one Lervo makes when a sub-conversation finishes: the folder stays on disk
 * whoever asked, and nothing else in the interface names it.
 */
export const useLeftFolders = create<{
  paths: readonly string[];
  /** Removals of which it is not known whether they left a folder; never shown as none. */
  unread: readonly UnreadFolders[];
  /** Whether the person asked to read the unread ones again and the core has not answered yet. */
  checking: boolean;
  dismiss: () => void;
  /** Drops the removals the notice speaks of; one with another reason is shown next. */
  dismissUnread: () => void;
}>((set) => ({
  paths: [],
  unread: [],
  checking: false,
  dismiss: () => set({ paths: [] }),
  dismissUnread: () =>
    set(({ unread }) => {
      const code = unreadNotice(unread)?.code;
      return { unread: unread.filter((removal) => removal.code !== code) };
    }),
}));

/** Adds the folders the removal of `workspaceId` left; one that is already named is named once. */
export function noteLeftFolders(workspaceId: string, left: readonly { path: string }[]): void {
  useLeftFolders.setState(({ paths, unread }) => ({
    paths: left.length === 0 ? paths : [...new Set([...paths, ...left.map(({ path }) => path)])],
    unread: unread.filter((removal) => removal.workspaceId !== workspaceId),
  }));
}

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
  const unknown = (code: string) =>
    useLeftFolders.setState(({ unread }) => ({
      unread: [
        ...unread.filter((removal) => removal.workspaceId !== workspaceId),
        { workspaceId, code },
      ],
    }));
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
  useLeftFolders.setState({ checking: true });
  for (const { workspaceId } of readable(unread)) await readLeftFolders(commands, workspaceId);
  useLeftFolders.setState({ checking: false });
}
