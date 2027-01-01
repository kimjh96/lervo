import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { onWatchGap, watchDirectory } from "@lervo/project-storage";

/**
 * The directory's identity, or null when it is gone. A directory removed and created again under
 * the same name is a new directory, and a kernel watch that follows the inode (inotify) stays on
 * the removed one.
 */
function directoryIdentity(directory: string): string | null {
  try {
    const stats = statSync(directory);
    return stats.isDirectory() ? `${stats.dev}:${stats.ino}` : null;
  } catch {
    return null;
  }
}

/**
 * What a path is now, so that two readings tell whether it changed in between. A directory is only
 * its identity: its times move with each entry, and the entries are read themselves.
 */
function pathMark(path: string): string {
  try {
    const stats = statSync(path, { bigint: true });
    if (stats.isDirectory()) return `${stats.ino}`;
    return `${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code ?? "unreadable";
  }
}

const ABSENT = "ENOENT";

/** What the watched paths of one directory were at the last notice. */
class KnownPaths {
  private marks: Map<string, string>;

  constructor(
    private readonly directory: string,
    /** The names watched in it, or null for every path below it. */
    private readonly names: ReadonlySet<string> | null,
    /** Hears why a tree could not be listed. */
    private readonly onFailure: (error: unknown) => void,
  ) {
    this.marks = this.read();
  }

  /** Takes in one change the watch delivered. It reads that path alone, however large the tree. */
  delivered(name: string | null): void {
    if (name === null) {
      this.marks = this.read();
      return;
    }
    const mark = pathMark(join(this.directory, name));
    if (mark === ABSENT) this.marks.delete(name);
    else this.marks.set(name, mark);
  }

  /** Whether anything differs. It reads every path, because a gap does not say what it hid. */
  changed(): boolean {
    const before = this.marks;
    this.marks = this.read();
    return (
      before.size !== this.marks.size ||
      [...this.marks].some(([name, mark]) => before.get(name) !== mark)
    );
  }

  private read(): Map<string, string> {
    const marks = new Map<string, string>();
    let names: Iterable<string>;
    try {
      names = this.names ?? readdirSync(this.directory, { recursive: true, encoding: "utf8" });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "unreadable";
      // A tree that is gone holds no paths. One that cannot be listed is not known to be empty, so
      // it is told, and its reason stands as what is known of it.
      if (code !== ABSENT) {
        this.onFailure(error);
        marks.set("", code);
      }
      return marks;
    }
    for (const name of names) {
      const mark = pathMark(join(this.directory, name));
      if (mark !== ABSENT) marks.set(name, mark);
    }
    return marks;
  }
}

/** An open watch: `end` closes it once, and answers whether the whole watch still runs. */
interface OpenWatch {
  end(): boolean;
}

/**
 * ADR-0602: notifies when any of `paths` is written, renamed into place or removed, through one
 * kernel watch per parent directory. A directory that does not exist yet is covered by a watch on
 * its nearest existing ancestor, which re-arms one level closer each time the next directory on
 * the way appears, and notifies once the target directory is watched, since its files may have
 * arrived with it. It returns the directories no ancestor could cover, so the caller can report
 * them; a watch that fails later notifies once and closes.
 *
 * ADR-1166: a change that a gap of the process's event stream swallowed is found after the gap, by
 * comparing what the paths are with what they were at the last notice.
 */
export function watchFiles(
  paths: readonly string[],
  notify: () => void,
  onFailure: (error: unknown) => void = () => undefined,
  /** Directories any change below which notifies, watched recursively. */
  trees: readonly string[] = [],
): { stop(): void; unwatched: string[] } {
  const unwatched: string[] = [];
  const recursiveDirectories = new Set(trees);
  const byDirectory = new Map<string, Set<string> | null>();
  for (const tree of trees) byDirectory.set(tree, null);
  for (const path of paths) {
    if (byDirectory.get(dirname(path)) === null) continue;
    const names = byDirectory.get(dirname(path)) ?? new Set<string>();
    names.add(basename(path));
    byDirectory.set(dirname(path), names);
  }
  const watches = new Set<OpenWatch>();
  let closed = false;
  const open = (
    directory: string,
    listener: (name: string | null) => void,
    /** Looks, after a gap, for a change the watch did not deliver. */
    look: () => void,
    recursive = false,
    /** Re-arms after the watched directory itself was removed or its watch failed. */
    rearm?: () => void,
  ): OpenWatch | "missing" | "failed" => {
    try {
      const identity = rearm === undefined ? null : directoryIdentity(directory);
      let ended = false;
      const end = () => {
        if (ended) return false;
        ended = true;
        stopLooking();
        watcher.close();
        watches.delete(opened);
        return !closed;
      };
      // ADR-0602: a removed directory ends its watch silently; re-arm toward it instead. One
      // created again before this was seen is another directory, so it re-arms too.
      const replaced = () => {
        if (rearm === undefined || directoryIdentity(directory) === identity) return false;
        if (end()) rearm();
        return true;
      };
      const watcher = watchDirectory(directory, { recursive }, (_event, name) => {
        if (!closed && !ended && !replaced()) listener(name);
      });
      const stopLooking = onWatchGap(() => {
        if (!closed && !ended && !replaced()) look();
      });
      const opened: OpenWatch = { end };
      watcher.on("error", (error) => {
        if (!end()) return;
        onFailure(error);
        notify();
        // One fresh watch; a failure to open it is reported by `open` itself.
        rearm?.();
      });
      watches.add(opened);
      return opened;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
      onFailure(error);
      return "failed";
    }
  };
  // Watches `directory`, or the nearest ancestor that exists for the next directory on the way.
  const arm = (directory: string, names: Set<string> | null, appeared: boolean): boolean => {
    // Read before the watch opens, so a change while it opens is found after the gap.
    const known = new KnownPaths(directory, names, onFailure);
    const target = open(
      directory,
      (name) => {
        if (names !== null && name !== null && !names.has(name)) return;
        known.delivered(name);
        notify();
      },
      () => {
        if (known.changed()) notify();
      },
      recursiveDirectories.has(directory),
      () => {
        // Its files went with it.
        notify();
        arm(directory, names, true);
      },
    );
    if (target !== "missing") {
      if (target !== "failed" && appeared) notify();
      return target !== "failed";
    }
    let child = directory;
    let ancestor = dirname(directory);
    while (ancestor !== child) {
      const step = basename(child);
      const next = child;
      // Replaced once the watch exists; an event before that cannot arrive synchronously.
      let descend = () => undefined as void;
      const watching = open(
        ancestor,
        (name) => {
          if (name === null || name === step) descend();
        },
        () => {
          if (existsSync(next)) descend();
        },
      );
      if (watching === "failed") return false;
      if (watching !== "missing") {
        descend = () => {
          if (watching.end()) arm(directory, names, true);
        };
        // The next directory may have appeared between the miss and this watch. One that appears
        // while the watch opens is seen after the gap its opening makes.
        if (existsSync(next)) descend();
        return true;
      }
      child = ancestor;
      ancestor = dirname(ancestor);
    }
    return false;
  };
  for (const [directory, names] of byDirectory)
    if (!arm(directory, names, false)) unwatched.push(directory);
  return {
    stop: () => {
      closed = true;
      for (const watching of [...watches]) watching.end();
    },
    unwatched,
  };
}
