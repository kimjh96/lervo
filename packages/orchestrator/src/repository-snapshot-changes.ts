import { createHash } from "node:crypto";

import type { RepositorySnapshot } from "./repository-snapshot-contract.js";
import { GIT_ENTRY } from "./repository-snapshot-git.js";
import type { ManagedFileChangeEvidence } from "./types.js";

/** The name of exactly these files with these hashes. */
export function repositoryRevision(files: Readonly<Record<string, string>>): string {
  const named = Object.keys(files)
    .sort()
    .map((path) => [path, files[path]]);
  return `sha256:${createHash("sha256").update(JSON.stringify(named)).digest("hex")}`;
}

/**
 * The files of a snapshot and Git's own entry, which no revision holds. A file that names another
 * Git folder gives the checkout another configuration, so a run that may change only what it was
 * asked to is compared by these, before and after it in one checkout.
 */
export function entriesOfCheckout({
  files,
  gitEntry,
}: RepositorySnapshot): Readonly<Record<string, string>> {
  return gitEntry == null ? files : { ...files, [GIT_ENTRY]: gitEntry };
}

/** The paths that differ between two captures of one checkout, Git's own entry included. */
export function changedRepositoryPaths(
  before: RepositorySnapshot,
  after: RepositorySnapshot,
): string[] {
  const [was, is] = [entriesOfCheckout(before), entriesOfCheckout(after)];
  const paths = new Set([...Object.keys(was), ...Object.keys(is)]);
  return [...paths].filter((path) => was[path] !== is[path]).sort();
}

/**
 * Captures the revision around a check that must leave its checkout as it found it. It is that of
 * `capture` until Git's entry is no longer what the first capture saw, and another one from then on.
 */
export function revisionWithinOneCheckout(
  capture: (repositoryRoot: string) => Promise<RepositorySnapshot>,
): (repositoryRoot: string) => Promise<string> {
  let first: RepositorySnapshot | undefined;
  return async (repositoryRoot) => {
    const now = await capture(repositoryRoot);
    first ??= now;
    return changedRepositoryPaths(first, now).includes(GIT_ENTRY)
      ? repositoryRevision({ ...now.files, [GIT_ENTRY]: now.gitEntry ?? "absent" })
      : now.revision;
  };
}

export interface ManagedRepositoryChangeInspection {
  changedPaths: string[];
  verifiedManagedPaths: string[];
  invalidManagedPaths: string[];
  unmanagedPaths: string[];
}

export function inspectManagedRepositoryChanges(input: {
  before: RepositorySnapshot;
  after: RepositorySnapshot;
  managedChanges: readonly ManagedFileChangeEvidence[];
}): ManagedRepositoryChangeInspection {
  const changedPaths = changedRepositoryPaths(input.before, input.after);
  const verifiedManagedPaths = new Set<string>();
  const invalidManagedPaths = new Set<string>();
  for (const change of input.managedChanges) {
    const beforeHash = input.before.files[change.path] ?? null;
    const afterHash = input.after.files[change.path] ?? null;
    if (
      verifiedManagedPaths.has(change.path) ||
      beforeHash !== change.beforeHash ||
      afterHash !== change.afterHash ||
      !changedPaths.includes(change.path)
    ) {
      invalidManagedPaths.add(change.path);
    } else {
      verifiedManagedPaths.add(change.path);
    }
  }
  return {
    changedPaths,
    verifiedManagedPaths: [...verifiedManagedPaths].sort(),
    invalidManagedPaths: [...invalidManagedPaths].sort(),
    unmanagedPaths: changedPaths.filter(
      (path) => !verifiedManagedPaths.has(path) || invalidManagedPaths.has(path),
    ),
  };
}
