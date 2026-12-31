// The ends of handed programs that no record says (ADR-1049). A runner keeps its program's end in
// its exit file and then writes the record; an older runner whose write is refused, or one that ends
// between the two, leaves the file alone. The core watches the directory of each wait it holds, and
// asks for a look when the file stands there and its record was not written. Nothing here polls.
import { access } from "node:fs/promises";
import { basename } from "node:path";

import { watchDirectory as openDirectoryWatch } from "@lervo/project-storage";

import { readFailureLine } from "./work-save-failures.js";
import { handedWaitDirectory } from "./work-wait-files.js";
import { exitPath } from "./work-wait-run-files.js";

/**
 * How long a runner has to write the record of an end it keeps, before the core does: longer than
 * the runner's own tries, so an end the runner writes costs no look of its own.
 */
const RUN_END_WRITTEN_WITHIN_MS = 10_000;

/** What the look tells of the run waits it reads. */
export interface RunEndsPort {
  /** The run waits of a repository that hold now, told before their files are read. */
  expect(root: string, held: readonly { itemId: string; since: string }[]): void;
  /** An end was read and its record could not be written, so it has to be tried again. */
  unwritten(root: string): void;
}

interface RunEndsWatchPorts {
  /** Runs once after a delay; answers how to call it off. */
  schedule(run: () => void, delayMs: number): () => void;
  report(message: string): void;
  /** Tells the name of what changed in a directory, or null when it is not known. */
  watchDirectory?: typeof watchDirectory;
}

const EXIT_FILE = basename(exitPath(""));

function watchDirectory(
  directory: string,
  changed: (name: string | null) => void,
  failed: (error: unknown) => void,
): () => void {
  const watcher = openDirectoryWatch(directory, {}, (_event, name) => changed(name));
  watcher.on("error", (error) => {
    watcher.close();
    failed(error);
  });
  return () => watcher.close();
}

/** One wait's directory, and the check of its exit file that is on its way. */
class WatchedRun {
  private stopWatch: (() => void) | null = null;
  private stopCheck: (() => void) | null = null;
  private stopped = false;

  constructor(
    private readonly directory: string,
    private readonly ports: Required<RunEndsWatchPorts>,
    private readonly ended: () => void,
  ) {}

  start(): void {
    try {
      this.stopWatch = this.ports.watchDirectory(
        this.directory,
        (name) => {
          if (name === null || name === EXIT_FILE) this.checkLater();
        },
        (error) => this.failed(error),
      );
    } catch (error) {
      this.failed(error);
    }
    // The system may begin to watch a moment after it was asked, so the file is checked once.
    this.checkLater();
  }

  stop(): void {
    this.stopped = true;
    this.stopCheck?.();
    this.stopWatch?.();
  }

  /** What is absent is no failure: the program still runs, or the read finds the wait lost. */
  private failed(error: unknown): void {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    this.ports.report(readFailureLine("work_run_end_unwatched", error));
  }

  private checkLater(): void {
    if (this.stopped || this.stopCheck !== null) return;
    this.stopCheck = this.ports.schedule(() => {
      this.stopCheck = null;
      void access(exitPath(this.directory)).then(
        () => {
          if (!this.stopped) this.ended();
        },
        (error: unknown) => this.failed(error),
      );
    }, RUN_END_WRITTEN_WITHIN_MS);
  }
}

/** The run waits of every repository a look read, while the app asks this process for the turns. */
export class WatchedRunEnds implements RunEndsPort {
  private readonly ports: Required<RunEndsWatchPorts>;
  private readonly watched = new Map<string, Map<string, WatchedRun>>();
  private readonly retries = new Map<string, () => void>();
  private readonly found = new Map<string, number>();
  private wake: (() => void) | null = null;

  constructor(ports: RunEndsWatchPorts) {
    this.ports = { watchDirectory, ...ports };
  }

  /** Begins to tell `changed` of ends left unwritten; answers how to stop. */
  start(changed: () => void): () => void {
    this.wake = changed;
    return () => {
      // A later start has a wake of its own by now.
      if (this.wake !== changed) return;
      this.wake = null;
      for (const runs of this.watched.values()) for (const run of runs.values()) run.stop();
      for (const stop of this.retries.values()) stop();
      this.watched.clear();
      this.retries.clear();
    };
  }

  /** How many times a repository was found to have an end no record says; it only grows. */
  foundIn(root: string): number {
    return this.found.get(root) ?? 0;
  }

  expect(root: string, held: readonly { itemId: string; since: string }[]): void {
    if (this.wake === null) return;
    const runs = this.watched.get(root) ?? new Map<string, WatchedRun>();
    const directories = new Set(
      held.map(({ itemId, since }) => handedWaitDirectory(root, itemId, since)),
    );
    for (const [directory, run] of runs) {
      if (directories.has(directory)) continue;
      run.stop();
      runs.delete(directory);
    }
    for (const directory of directories) {
      if (runs.has(directory)) continue;
      const run = new WatchedRun(directory, this.ports, () => this.foundEnd(root));
      runs.set(directory, run);
      run.start();
    }
    if (runs.size > 0) this.watched.set(root, runs);
    else this.watched.delete(root);
  }

  unwritten(root: string): void {
    if (this.wake === null || this.retries.has(root)) return;
    const stop = this.ports.schedule(() => {
      this.retries.delete(root);
      this.foundEnd(root);
    }, RUN_END_WRITTEN_WITHIN_MS);
    this.retries.set(root, stop);
  }

  private foundEnd(root: string): void {
    this.found.set(root, this.foundIn(root) + 1);
    this.wake?.();
  }
}
