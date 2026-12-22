import { create } from "zustand";

/**
 * The folders removals left on disk because they stand where Lervo makes no worktree (ADR-0884),
 * by path, oldest first. The start screen shows them until the person dismisses them. Any removal
 * adds to them, also one Lervo makes when a sub-conversation finishes: the folder stays on disk
 * whoever asked, and nothing else in the interface names it.
 */
export const useLeftFolders = create<{
  paths: readonly string[];
  dismiss: () => void;
}>((set) => ({
  paths: [],
  dismiss: () => set({ paths: [] }),
}));

/** Adds the folders one removal left; one that is already named is named once. */
export function noteLeftFolders(left: readonly { path: string }[]): void {
  if (left.length === 0) return;
  useLeftFolders.setState(({ paths }) => ({
    paths: [...new Set([...paths, ...left.map((folder) => folder.path)])],
  }));
}
