import type { FSWatcher } from "node:fs";

import { watchDirectory } from "@lervo/project-storage";

import { isWithinRepositoryPath } from "./repository-change-classification.js";

/** The directory watches one repository holds open, by the path each was opened for. */
export interface RepositoryWatchHandles {
  has(path: string): boolean;
  paths(): string[];
  /** Answers whether the watch began: a directory that is gone begins none. */
  open(
    key: string,
    path: string,
    recursive: boolean,
    listener: (event: string, name?: string) => void,
  ): boolean;
  /**
   * Closes the watch of a directory that was removed, moved, or replaced, and every watch below it:
   * on Linux those follow the old directory, not the one now at the same path.
   */
  closeDirectory(directory: string): void;
  closeAll(): void;
}

export function repositoryWatchHandles(options: {
  foldCase: boolean;
  /** Called when an open watch ends with an error. */
  lost: (error: unknown) => void;
}): RepositoryWatchHandles {
  const watchers = new Map<string, FSWatcher>();
  return {
    has: (path) => watchers.has(path),
    paths: () => [...watchers.keys()],
    open: (key, path, recursive, listener) => {
      try {
        const watcher = watchDirectory(path, { recursive }, (event, filename) =>
          listener(event, filename ?? undefined),
        );
        watcher.on("error", options.lost);
        watchers.set(key, watcher);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        return false;
      }
    },
    closeDirectory: (directory) => {
      if (!watchers.has(directory)) return;
      for (const [path, watcher] of watchers) {
        if (!isWithinRepositoryPath(directory, path, options.foldCase)) continue;
        watcher.close();
        watchers.delete(path);
      }
    },
    closeAll: () => {
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
    },
  };
}
