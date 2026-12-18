import type { BigIntStats, Dirent } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { sep } from "node:path";

import { isIgnorableFilesystemMetadata, isNestedGitWorkingTree } from "./filesystem-metadata.js";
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
  | { kind: "file"; path: string; absolute: string; stat: ScanWalkFileStat }
  | { kind: "failure"; error: unknown };

/** `skipped` once the walk passed the file limit, which then fails the scan. */
type ScanWalkFileStat =
  | { kind: "observed"; stats: BigIntStats }
  | { kind: "failed"; error: unknown }
  | { kind: "skipped" };

export interface ScanWalk {
  steps: ScanWalkStep[];
  /** More files than `maxFiles` passed the walk's filters; the steps then stop short. */
  passedFileLimit: boolean;
}

export interface ScanWalkInput {
  /** Absolute and resolved. */
  root: string;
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
 */
export async function walkRepositoryScanTree(input: ScanWalkInput): Promise<ScanWalk> {
  // The default collator orders names exactly as `localeCompare` without arguments, which the
  // sequential walk used, and is faster to reuse.
  const nameOrder = new Intl.Collator();
  let walkedFiles = 0;

  const passedFileLimit = () => walkedFiles > input.maxFiles;

  const visit = async (directory: string, prefix: string): Promise<ScanWalkStep[]> => {
    if (passedFileLimit()) return [];
    let entries: Dirent[];
    try {
      input.signal?.throwIfAborted();
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      return [{ kind: "failure", error }];
    }
    const listing: ScanWalkStep = { kind: "listing", directory, entries: [...entries] };
    entries.sort((left, right) => nameOrder.compare(left.name, right.name));
    const visited = await Promise.all(entries.map((entry) => visitEntry(directory, prefix, entry)));
    const steps: ScanWalkStep[] = [listing];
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
      return [{ kind: "failure", error }];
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
        return [{ kind: "failure", error }];
      }
      return nested ? [{ kind: "nested_working_tree", absolute }] : visit(absolute, path);
    }
    if (!entry.isFile()) return [];
    walkedFiles += 1;
    // Past the limit the scan fails, so no further file is stat'ed.
    const stat: ScanWalkFileStat = passedFileLimit()
      ? { kind: "skipped" }
      : await lstat(absolute, { bigint: true }).then(
          (stats) => ({ kind: "observed", stats }),
          (error: unknown) => ({ kind: "failed", error }),
        );
    return [{ kind: "file", path, absolute, stat }];
  };

  const steps = await visit(input.root, "");
  return { steps, passedFileLimit: passedFileLimit() };
}

/** A listed name that is not one path segment would let a joined path leave its directory. */
function unsafeEntryName(name: string): boolean {
  return name === "" || name === "." || name === ".." || name.includes("/") || name.includes(sep);
}
