import type { FSWatcher } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, resolve } from "node:path";

import { watchDirectory } from "@lervo/project-storage";

import {
  locateRepositoryEvent,
  needsRecursiveWatch,
  type RepositoryWatchBase,
} from "./repository-change-bases.js";
import {
  classifyRepositoryChange,
  createRepositoryChangeScope,
  isWithinRepositoryPath,
} from "./repository-change-classification.js";
import { listRepositoryChangeDirectories } from "./repository-change-directories.js";
import { repositoryChangeGit } from "./repository-change-git.js";
import { repositoryWatchReporter } from "./repository-watch-state.js";
import {
  defaultRepositoryChangeWatchMode,
  foldsRepositoryPathCase,
  type RepositoryChangeWatchMode,
} from "./repository-change-platform.js";

/**
 * Watches source directories and Git coordinates, ignoring caches and Git object storage.
 *
 * ADR-0602: notifications are level-triggered: a wake makes the caller read the repository state
 * itself, so any notification after the last change brings it up to date. There is no recovery
 * poll. Nothing reports a change made in a directory before its watch began, whether the directory
 * is new or was replaced under the same name. A refresh that began watching any therefore notifies
 * and reads the scope again, until a read finds nothing more to watch. A watch that cannot be armed
 * or fails is recorded as `repository_watch_unavailable` and reported through `failed`, so the
 * caller re-reads at once and restarts the watch.
 */
export async function watchRepositoryChanges(
  root: string,
  notify: () => void,
  failed: () => void = notify,
  options: { watchMode?: RepositoryChangeWatchMode } = {},
): Promise<() => void> {
  const watchMode = options.watchMode ?? defaultRepositoryChangeWatchMode(process.platform);
  const foldCase = foldsRepositoryPathCase(process.platform);
  const watchers = new Map<string, FSWatcher>();
  const report = repositoryWatchReporter(root);
  let stopped = false;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshing: Promise<void> | undefined;
  const git = repositoryChangeGit(root);
  const gitDirectory = resolve(root, (await git.read(["rev-parse", "--git-dir"])).trim());
  const commonDirectory = resolve(root, (await git.read(["rev-parse", "--git-common-dir"])).trim());
  const state = resolve(root, ".lervo/state");
  const gitRoots = new Set([gitDirectory, commonDirectory]);
  let covered: ReadonlySet<string> = new Set();
  let scope = createRepositoryChangeScope({ directories: [], state, gitRoots, foldCase });
  // Logical bases with a known real path; events from any handle are classified in their frame.
  const bases = new Map<string, RepositoryWatchBase>();

  const close = () => {
    stopped = true;
    if (refreshTimer !== undefined) clearTimeout(refreshTimer);
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
  };
  const scheduleRefresh = () => {
    if (stopped || refreshTimer !== undefined) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      if (refreshing !== undefined) {
        scheduleRefresh();
        return;
      }
      refreshing = refresh()
        .catch(() => {
          close();
          failed();
        })
        .finally(() => {
          refreshing = undefined;
        });
    }, 250);
  };
  const open = (
    key: string,
    path: string,
    recursive: boolean,
    listener: (event: string, name?: string) => void,
  ): boolean => {
    try {
      const watcher = watchDirectory(path, { recursive }, (event, filename) =>
        listener(event, filename ?? undefined),
      );
      watcher.on("error", (error) => {
        // ADR-0602: a lost watch is visible until a new one is armed.
        void report.failed(error);
        close();
        failed();
      });
      watchers.set(key, watcher);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return false;
    }
  };
  // Opens only bases without a handle: a missing base is retried on the next refresh, while an
  // open handle is never closed or reopened, which would rebuild the macOS FSEventStream.
  const openRecursive = async (): Promise<boolean> => {
    let began = false;
    for (const logical of [root, commonDirectory, gitDirectory, state]) {
      if (watchers.has(logical)) continue;
      let real: string;
      try {
        real = await realpath(logical);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      if (stopped) return false;
      if (watchers.has(logical)) continue;
      const candidate = { logical, real };
      bases.set(logical, candidate);
      const watched = [...watchers.keys()].flatMap((key) => bases.get(key) ?? []);
      if (!needsRecursiveWatch(candidate, watched, foldCase)) continue;
      const opened = open(logical, real, true, (event, name) => {
        const location = locateRepositoryEvent(candidate, name, [...bases.values()], foldCase);
        const decision = classifyRepositoryChange(event, location.base, location.filename, scope);
        if (!decision.notify) return;
        notify();
        if (decision.refresh) scheduleRefresh();
      });
      began ||= opened;
    }
    return began;
  };
  const openDirectory = (path: string) =>
    open(path, path, false, (event, name) => {
      const decision = classifyRepositoryChange(event, path, name, scope);
      if (!decision.notify) return;
      if (event === "rename" && name !== undefined) {
        const changed = name === basename(path) ? path : resolve(path, name);
        closeDirectoryWatches(watchers, changed, foldCase);
      }
      notify();
      if (decision.refresh) scheduleRefresh();
    });
  const refresh = async () => {
    const directories = await listRepositoryChangeDirectories({
      root,
      state,
      gitRoots,
      commonDirectory,
      git,
    });
    if (stopped) return;
    const known = covered;
    covered = directories;
    scope = createRepositoryChangeScope({ directories, state, gitRoots, foldCase });
    let began: boolean;
    if (watchMode === "recursive") {
      began = (await openRecursive()) || [...directories].some((path) => !known.has(path));
    } else {
      for (const path of watchers.keys())
        if (!directories.has(path)) closeDirectoryWatches(watchers, path, foldCase);
      const missing = [...directories].filter((path) => !watchers.has(path));
      began = missing.map(openDirectory).includes(true);
    }
    if (stopped || !began) return;
    // Every caller reads the repository itself once this function has returned an armed watch.
    if (known.size > 0) notify();
    scheduleRefresh();
  };
  try {
    await refresh();
    await report.armed();
  } catch (error) {
    await report.failed(error);
    close();
    throw error;
  }
  return () => {
    close();
    void report.armed();
  };
}

/**
 * Closes the watch of a directory that was removed, moved, or replaced, and every watch below it:
 * on Linux those follow the old directory, not the one now at the same path.
 */
function closeDirectoryWatches(
  watchers: Map<string, FSWatcher>,
  directory: string,
  foldCase: boolean,
): void {
  if (!watchers.has(directory)) return;
  for (const [path, watcher] of watchers) {
    if (!isWithinRepositoryPath(directory, path, foldCase)) continue;
    watcher.close();
    watchers.delete(path);
  }
}
