import { lstatSync, readdirSync, type BigIntStats, type Dirent } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { setImmediate as nextTurn } from "node:timers/promises";

import type { GitIgnoredPaths, ObserveGitIgnoredPaths } from "./git-ignored-paths.js";
import type { ObserveGitRevision } from "./git-revision-source.js";
import { observeGitScanOpening, type GitScanOpening } from "./git-scan-opening.js";

/** Paths observed in one turn of the event loop: about a millisecond when their metadata is cached. */
const OBSERVATIONS_PER_TURN = 256;

/** A file stat with the time its call was issued: the earliest moment the stat can describe. */
export interface ObservedFileStat {
  stats: BigIntStats;
  observedAtMilliseconds: number;
}

/**
 * ADR-0837: the repository as one scan attempt observed it. A reuse check that misses leaves its
 * Git opening, listings, and stats here, and the scan that follows reads them instead of observing
 * the repository a second time. Each observation stands for the moment it was taken, so a later
 * change makes the next reuse check miss, as a change after any scan's own observation does.
 *
 * Only successful observations are kept; a failed one is observed again by its next caller.
 */
export class RepositoryScanObservations {
  private readonly openings = new KeptObservations<GitScanOpening>();
  private readonly listed = new KeptObservations<readonly Dirent[]>();
  private readonly stats = new KeptObservations<ObservedFileStat>();

  constructor(private readonly now: () => number) {}

  /** Nothing observed yet, on the same clock: for an attempt that must see the repository anew. */
  again(): RepositoryScanObservations {
    return new RepositoryScanObservations(this.now);
  }

  /**
   * The scan's Git opening and its ignored paths. They are kept only for the default observers;
   * an injected observer observes on every call.
   */
  opening(
    root: string,
    observers: {
      observeRevision?: ObserveGitRevision;
      observeIgnoredPaths?: ObserveGitIgnoredPaths;
    },
  ): Promise<GitScanOpening> {
    if (observers.observeRevision !== undefined || observers.observeIgnoredPaths !== undefined)
      return observeGitScanOpening(root, observers);
    return this.openings.observe(root, async () => {
      const opening = await observeGitScanOpening(root, {});
      let ignored: Promise<GitIgnoredPaths> | undefined;
      return {
        revisionBefore: opening.revisionBefore,
        observeIgnoredPaths: () => (ignored ??= opening.observeIgnoredPaths()),
      };
    });
  }

  /** The entries of `directory`; callers copy before reordering them. */
  listing(directory: string): Promise<readonly Dirent[]> {
    return this.listed.observe(directory, () => readdir(directory, { withFileTypes: true }));
  }

  stat(absolute: string): Promise<ObservedFileStat> {
    return this.stats.observe(absolute, async () => {
      const observedAtMilliseconds = this.now();
      return { stats: await lstat(absolute, { bigint: true }), observedAtMilliseconds };
    });
  }

  /**
   * `listing` of every directory, in their order, for a caller that needs them all (ADR-1043); null
   * for one that is not there.
   */
  everyListing(
    directories: readonly string[],
    signal?: AbortSignal,
  ): Promise<(readonly Dirent[] | null)[]> {
    return this.listed.observeEvery(
      directories,
      (directory) => readdirSync(directory, { withFileTypes: true }),
      signal,
    );
  }

  /**
   * `stat` of every file, in their order, for a caller that needs them all (ADR-1043); null for one
   * that is not there.
   */
  everyStat(
    absolutes: readonly string[],
    signal?: AbortSignal,
  ): Promise<(ObservedFileStat | null)[]> {
    return this.stats.observeEvery(
      absolutes,
      (absolute) => {
        const observedAtMilliseconds = this.now();
        return { stats: lstatSync(absolute, { bigint: true }), observedAtMilliseconds };
      },
      signal,
    );
  }
}

/** Whether a path failed because it, or a directory above it, is gone. */
function notThere(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** Observations by path. One that failed is not kept, so its next caller observes again. */
class KeptObservations<T> {
  private readonly kept = new Map<string, T | Promise<T>>();

  observe(key: string, observe: () => Promise<T>): Promise<T> {
    const known = this.kept.get(key);
    if (known !== undefined) return Promise.resolve(known);
    const observed = observe();
    this.kept.set(key, observed);
    observed.catch(() => {
      if (this.kept.get(key) === observed) this.kept.delete(key);
    });
    return observed;
  }

  /**
   * Observes every key on this thread. A promise and a thread-pool hop for each of ten thousand
   * paths cost several times what the calls themselves do. Other work gets a turn, and an abort is
   * seen, after each `OBSERVATIONS_PER_TURN` paths. A path that is not there gives null, which is not
   * kept: whoever observes it next looks again.
   */
  async observeEvery(
    keys: readonly string[],
    observe: (key: string) => T,
    signal: AbortSignal | undefined,
  ): Promise<(T | null)[]> {
    const observations: (T | null)[] = [];
    for (const [index, key] of keys.entries()) {
      if (index % OBSERVATIONS_PER_TURN === 0) {
        if (index > 0) await nextTurn();
        signal?.throwIfAborted();
      }
      let known = this.kept.get(key);
      if (known === undefined) {
        try {
          known = observe(key);
        } catch (error) {
          if (!notThere(error)) throw error;
          observations.push(null);
          continue;
        }
        this.kept.set(key, known);
      }
      observations.push(known instanceof Promise ? await known : known);
    }
    return observations;
  }
}
