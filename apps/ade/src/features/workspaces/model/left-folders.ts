import { create } from "zustand";

/** A removal whose left folders could not be read, and why: the core's code or the transport's. */
export interface UnreadFolders {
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
  /** Drops the removals that failed with `code`; one with another reason is shown next. */
  dismissUnread: (code: string) => void;
}>((set) => ({
  paths: [],
  unread: [],
  checking: false,
  dismiss: () => set({ paths: [] }),
  dismissUnread: (code) =>
    set(({ unread }) => ({ unread: unread.filter((removal) => removal.code !== code) })),
}));

/** Adds the folders the removal of `workspaceId` left; one that is already named is named once. */
export function noteLeftFolders(workspaceId: string, left: readonly { path: string }[]): void {
  useLeftFolders.setState(({ paths, unread }) => ({
    paths: left.length === 0 ? paths : [...new Set([...paths, ...left.map(({ path }) => path)])],
    unread: unread.filter((removal) => removal.workspaceId !== workspaceId),
  }));
}

/** Notes that what the removal of `workspaceId` left is unknown, and why. */
export function noteUnreadFolders(workspaceId: string, code: string): void {
  useLeftFolders.setState(({ unread }) => ({
    unread: [
      ...unread.filter((removal) => removal.workspaceId !== workspaceId),
      { workspaceId, code },
    ],
  }));
}

/** Notes whether the unread ones are being read again. */
export const noteChecking = (checking: boolean) => useLeftFolders.setState({ checking });
