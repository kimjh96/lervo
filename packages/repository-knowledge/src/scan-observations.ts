import type { BigIntStats, Dirent } from "node:fs";
import { lstat, readdir } from "node:fs/promises";

import type { GitIgnoredPaths, ObserveGitIgnoredPaths } from "./git-ignored-paths.js";
import type { ObserveGitRevision } from "./git-revision-source.js";
import { observeGitScanOpening, type GitScanOpening } from "./git-scan-opening.js";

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
  private readonly openings = new Map<string, Promise<GitScanOpening>>();
  private readonly listings = new Map<string, Promise<Dirent[]>>();
  private readonly stats = new Map<string, Promise<ObservedFileStat>>();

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
    return remembered(this.openings, root, async () => {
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
    return remembered(this.listings, directory, () => readdir(directory, { withFileTypes: true }));
  }

  stat(absolute: string): Promise<ObservedFileStat> {
    return remembered(this.stats, absolute, async () => {
      const observedAtMilliseconds = this.now();
      return { stats: await lstat(absolute, { bigint: true }), observedAtMilliseconds };
    });
  }
}

function remembered<T>(
  observations: Map<string, Promise<T>>,
  key: string,
  observe: () => Promise<T>,
): Promise<T> {
  const known = observations.get(key);
  if (known !== undefined) return known;
  const observed = observe();
  observations.set(key, observed);
  observed.catch(() => {
    if (observations.get(key) === observed) observations.delete(key);
  });
  return observed;
}
