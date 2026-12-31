import type { BigIntStats, Dirent } from "node:fs";
import { sep } from "node:path";

import { isIgnorableFilesystemMetadata, isNestedGitWorkingTree } from "./filesystem-metadata.js";
import { inOneOrder } from "@lervo/name-order-contract";
import type { RepositoryScanObservations } from "./scan-observations.js";
import { RepositoryKnowledgeError } from "./types.js";

/**
 * One observation of the scan walk, in the order a sequential depth-first walk in sorted name
 * order records it. A failure is an observation too, so the scan reports the failure a sequential
 * walk would have met first, after the files it would have counted before it.
 */
export type ScanWalkStep =
  | { kind: "listing"; directory: string; entries: readonly Dirent[] }
  | { kind: "excluded"; path: string }
  | { kind: "symbolic_link"; path: string }
  | { kind: "nested_working_tree"; absolute: string }
  | { kind: "directory_not_entered"; path: string }
  | { kind: "file"; path: string; absolute: string; stat: ScanWalkFileStat }
  | { kind: "failure"; error: unknown };

/** `skipped` once the walk passed the file limit, which then fails the scan. */
export type ScanWalkFileStat =
  | { kind: "observed"; stats: BigIntStats; observedAtMilliseconds: number }
  | { kind: "failed"; error: unknown }
  | { kind: "skipped" };

export interface ScanWalk {
  steps: ScanWalkStep[];
  /** More files than `maxFiles` passed the walk's filters; the steps then stop short. */
  passedFileLimit: boolean;
}

export interface ScanWalkInput {
  /** The directory the walk begins in, absolute and resolved. */
  root: string;
  /** The repository path of `root`; the repository itself when absent. */
  prefix?: string;
  /** Whether the walk goes into a directory it meets; into every one when absent. */
  enters?: (absolute: string) => boolean;
  /**
   * Where the walk reads listings and stats: what an earlier reuse check of the same attempt
   * observed is not observed again (ADR-0837).
   */
  observations: RepositoryScanObservations;
  /** Abandons the walk at its next directory listing (ADR-0825). */
  signal?: AbortSignal;
  /** Policy exclusion: an excluded file or symbolic link is recorded, never read. */
  excluded: (path: string) => boolean;
  /** Git-ignored untracked paths, which the walk skips without a record (ADR-0433). */
  ignored: (path: string, isDirectory: boolean) => boolean;
  /** More walked files than this fail the scan, so the walk stops observing once it passes it. */
  maxFiles: number;
}

/**
 * Walks the repository with every listing, `.git` probe, and file stat of a directory in flight
 * at once, and returns the steps in sorted depth-first order, so the scan's sources, candidates,
 * and fingerprint do not depend on which call finished first. Only libuv's thread pool runs the
 * calls, a few at a time, and none holds a descriptor open between calls.
 *
 * Under the file limit the concurrent walk observes the whole tree, so its ordered steps are the
 * sequential walk's. Past it, which file passes the limit and whether a failure comes first depend
 * on the order the walk reaches them, and the concurrent walk counts in completion order; the walk
 * then visits the tree again one entry at a time, which stops where the sequential walk stopped.
 */
export async function walkRepositoryScanTree(input: ScanWalkInput): Promise<ScanWalk> {
  const concurrent = await walkInMode(input, "concurrent");
  return concurrent.passedFileLimit ? walkInMode(input, "sequential") : concurrent;
}

/**
 * `concurrent` visits a directory's entries at once and stops observing once the files it counted
 * in completion order pass the limit. `sequential` visits them one at a time, so it counts in
 * sorted depth-first order and stops at the first failure or the first file past the limit.
 */
type ScanWalkMode = "concurrent" | "sequential";

async function walkInMode(input: ScanWalkInput, mode: ScanWalkMode): Promise<ScanWalk> {
  let walkedFiles = 0;
  let failed = false;

  const passedFileLimit = () => walkedFiles > input.maxFiles;
  const stopped = () => passedFileLimit() || (mode === "sequential" && failed);
  const failure = (error: unknown): ScanWalkStep => {
    failed = true;
    return { kind: "failure", error };
  };

  const visit = async (directory: string, prefix: string): Promise<ScanWalkStep[]> => {
    if (stopped()) return [];
    let listed: readonly Dirent[];
    try {
      input.signal?.throwIfAborted();
      listed = await input.observations.listing(directory);
    } catch (error) {
      return [failure(error)];
    }
    const steps: ScanWalkStep[] = [{ kind: "listing", directory, entries: listed }];
    // A sorted copy: the listing is shared with whoever observed it first.
    const entries = [...listed].sort((left, right) => inOneOrder(left.name, right.name));
    if (mode === "sequential") {
      for (const entry of entries) {
        if (stopped()) break;
        steps.push(...(await visitEntry(directory, prefix, entry)));
      }
      return steps;
    }
    const visited = await Promise.all(entries.map((entry) => visitEntry(directory, prefix, entry)));
    for (const entrySteps of visited) for (const step of entrySteps) steps.push(step);
    return steps;
  };

  const visitEntry = async (
    directory: string,
    prefix: string,
    entry: Dirent,
  ): Promise<ScanWalkStep[]> => {
    if (isIgnorableFilesystemMetadata(entry)) return [];
    if (unsafeEntryName(entry.name)) {
      const error = new RepositoryKnowledgeError(
        "knowledge_source_unsafe",
        `${entry.name} in ${directory} escapes the repository root.`,
      );
      return [failure(error)];
    }
    // Joined as strings: a listed name has no separator, so resolving and relativizing each entry
    // gives the same path for more work.
    const absolute = `${directory.endsWith(sep) ? directory : `${directory}${sep}`}${entry.name}`;
    const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (input.excluded(path))
      return entry.isFile() || entry.isSymbolicLink() ? [{ kind: "excluded", path }] : [];
    if (input.ignored(path, entry.isDirectory())) return [];
    if (entry.isSymbolicLink()) return [{ kind: "symbolic_link", path }];
    if (entry.isDirectory()) {
      let nested: boolean;
      try {
        nested = await isNestedGitWorkingTree(absolute);
      } catch (error) {
        return [failure(error)];
      }
      if (nested) return [{ kind: "nested_working_tree", absolute }];
      if (input.enters?.(absolute) === false) return [{ kind: "directory_not_entered", path }];
      return visit(absolute, path);
    }
    if (!entry.isFile()) return [];
    walkedFiles += 1;
    // Past the limit the scan fails, so no further file is stat'ed.
    const stat: ScanWalkFileStat = passedFileLimit()
      ? { kind: "skipped" }
      : await input.observations.stat(absolute).then(
          ({ stats, observedAtMilliseconds }) => ({
            kind: "observed",
            stats,
            observedAtMilliseconds,
          }),
          (error: unknown) => {
            failed = true;
            return { kind: "failed", error };
          },
        );
    return [{ kind: "file", path, absolute, stat }];
  };

  const steps = await visit(input.root, input.prefix ?? "");
  return { steps, passedFileLimit: passedFileLimit() };
}

/** A listed name that is not one path segment would let a joined path leave its directory. */
function unsafeEntryName(name: string): boolean {
  return name === "" || name === "." || name === ".." || name.includes("/") || name.includes(sep);
}
