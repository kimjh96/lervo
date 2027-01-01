import { realpath } from "node:fs/promises";
import { basename, resolve } from "node:path";

import {
  locateRepositoryEvent,
  needsRecursiveWatch,
  type RepositoryWatchBase,
} from "./repository-change-bases.js";
import {
  classifyRepositoryChange,
  createRepositoryChangeScope,
} from "./repository-change-classification.js";
import { listRepositoryChangeDirectories } from "./repository-change-directories.js";
import { repositoryChangeGit } from "./repository-change-git.js";
import { lookAtRepositoryAfterGaps } from "./repository-gap-look.js";
import { repositoryRequestMarks } from "./repository-request-marks.js";
import { repositoryWatchHandles } from "./repository-watch-handles.js";
import { repositoryWatchReporter } from "./repository-watch-state.js";
import {
  defaultRepositoryChangeWatchMode,
  foldsRepositoryPathCase,
  type RepositoryChangeWatchMode,
} from "./repository-change-platform.js";
import { convergenceRepositoryDigest } from "./source-fingerprint.js";

/** What the look after a gap compares: the repository's digest and its request files. */
async function repositoryReading(
  root: string,
  state: string,
  digest: (root: string) => Promise<string> = convergenceRepositoryDigest,
): Promise<string> {
  return (await Promise.all([digest(root), repositoryRequestMarks(state)])).join(" ");
}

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
 *
 * ADR-1166: a change that a gap of the process's event stream swallowed is found after the gap, by
 * comparing the repository's digest and its request files with the ones before it. The digest is the
 * resident's own fence. A request can change when the resident wakes next while the digest stays, so
 * it is compared beside it.
 */
export async function watchRepositoryChanges(
  root: string,
  notify: () => void,
  failed: () => void = notify,
  options: {
    watchMode?: RepositoryChangeWatchMode;
    /** What the repository is, read after a gap beside its request files. */
    digest?: (root: string) => Promise<string>;
  } = {},
): Promise<() => void> {
  const watchMode = options.watchMode ?? defaultRepositoryChangeWatchMode(process.platform);
  const foldCase = foldsRepositoryPathCase(process.platform);
  const report = repositoryWatchReporter(root);
  const watches = repositoryWatchHandles({
    foldCase,
    lost: (error) => {
      // ADR-0602: a lost watch is visible until a new one is armed.
      void report.failed(error);
      close();
      failed();
    },
  });
  let stopped = false;
  let stopLooking: (() => void) | undefined;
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
    stopLooking?.();
    watches.closeAll();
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
  // Opens only bases without a handle: a missing base is retried on the next refresh, while an
  // open handle is never closed or reopened, which would rebuild the macOS FSEventStream.
  const openRecursive = async (): Promise<boolean> => {
    let began = false;
    for (const logical of [root, commonDirectory, gitDirectory, state]) {
      if (watches.has(logical)) continue;
      let real: string;
      try {
        real = await realpath(logical);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      if (stopped) return false;
      if (watches.has(logical)) continue;
      const candidate = { logical, real };
      bases.set(logical, candidate);
      const watched = watches.paths().flatMap((key) => bases.get(key) ?? []);
      if (!needsRecursiveWatch(candidate, watched, foldCase)) continue;
      const opened = watches.open(logical, real, true, (event, name) => {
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
    watches.open(path, path, false, (event, name) => {
      const decision = classifyRepositoryChange(event, path, name, scope);
      if (!decision.notify) return;
      if (event === "rename" && name !== undefined) {
        const changed = name === basename(path) ? path : resolve(path, name);
        watches.closeDirectory(changed);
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
      for (const path of watches.paths()) if (!directories.has(path)) watches.closeDirectory(path);
      const missing = [...directories].filter((path) => !watches.has(path));
      began = missing.map(openDirectory).includes(true);
    }
    if (stopped || !began) return;
    // Every caller reads the repository itself once this function has returned an armed watch.
    if (known.size > 0) notify();
    scheduleRefresh();
  };
  try {
    await refresh();
    stopLooking = await lookAtRepositoryAfterGaps({
      read: () => repositoryReading(root, state, options.digest),
      // A directory that arrived in the gap is not watched yet, so what to watch is read again too.
      changed: () => {
        notify();
        scheduleRefresh();
      },
    });
    // A watch that failed meanwhile closed before there was a look to stop.
    if (stopped) stopLooking();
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
