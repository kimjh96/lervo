// Where a hosted session works (Lervo ADE sessions, "Hosted launches"): the worktree Lervo made
// for the branch its launch record names. A launch record keeps the branch, not the path, and a
// session may check out another branch in its worktree, so the branch checked out there does not
// say whose worktree it is. On 2026-11-30 such a worktree read as gone: a conversation's turns
// failed with `workspace_not_found`, and a member's next mention prepared a second workspace and
// session beside the one that worked (GitHub issue 742).
import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";

import {
  defaultRepositoryRegistryPath,
  resolveRegisteredRepository,
} from "@lervo/repository-registry";

import { CommandFailure } from "./command-error-output.js";
import { hostedLaunchRecordsPath, latestHostedLaunchOfSession } from "./hosted-launch-records.js";
import { isRegisteredWorktree } from "./registered-worktree.js";
import { workspacePathFor } from "./workspace-start.js";
import { listWorktreesOrNone, type WorktreeListing } from "./workspace-start-effects.js";

/** A path as the file system resolves it, or as written when nothing stands there. */
const real = (path: string): Promise<string> => realpath(path).catch(() => path);

/**
 * The worktree of a session whose launch record names `branch`: the one at the path Lervo
 * derives from that branch, whatever it has checked out now; else the one that has the branch
 * checked out, as for a worktree made under another workspaces home; else null.
 *
 * Both sides are compared by real path. Git lists a worktree by its real path, and a workspaces
 * home reached through a symbolic link derives another spelling of it: compared as written, a
 * sound worktree that switched branches read as a directory the repository does not list.
 */
export async function worktreeIn(
  listing: WorktreeListing,
  repositoryRoot: string,
  branch: string,
): Promise<string | null> {
  if (listing.paths.has(workspacePathFor(repositoryRoot, branch)))
    return workspacePathFor(repositoryRoot, branch);
  return (await worktreesIn(listing, repositoryRoot, [branch])).get(branch) ?? null;
}

/** The worktree of each branch that has one, as `worktreeIn` finds it, the listing resolved once. */
export async function worktreesIn(
  listing: WorktreeListing,
  repositoryRoot: string,
  branches: Iterable<string>,
): Promise<Map<string, string>> {
  const actual = new Set(await Promise.all([...listing.paths].map(real)));
  const found = new Map<string, string>();
  for (const branch of new Set(branches)) {
    const made = workspacePathFor(repositoryRoot, branch);
    const worktree =
      listing.paths.has(made) || actual.has(await real(made)) ? made : listing.byBranch.get(branch);
    if (worktree !== undefined) found.set(branch, worktree);
  }
  return found;
}

/**
 * The worktree of a session whose launch record names `branch`, as `worktreeIn` finds it. One that
 * stands where Lervo made it is known from its own Git entry; only another asks for the
 * repository's `listing`, whose time grows with every worktree the repository has.
 */
export async function worktreeOfRecord(
  repositoryRoot: string,
  record: { readonly branch: string },
  listing: () => Promise<WorktreeListing> = () => listWorktreesOrNone(repositoryRoot),
): Promise<string | null> {
  const made = workspacePathFor(repositoryRoot, record.branch);
  if (await isRegisteredWorktree(repositoryRoot, made)) return made;
  return worktreeIn(await listing(), repositoryRoot, record.branch);
}

/** The worktree of the session `sessionId`, by its latest launch record; null when none names it. */
export async function worktreeOfSession(sessionId: string): Promise<string | null> {
  const record = await latestHostedLaunchOfSession(hostedLaunchRecordsPath(), sessionId);
  if (record === null) return null;
  const repository = await resolveRegisteredRepository({
    registryPath: defaultRepositoryRegistryPath(),
    projectId: record.projectId,
  });
  return repository === null ? null : worktreeOfRecord(repository.repositoryRoot, record);
}

/**
 * Why a session's worktree cannot be found. `missing`: nothing stands at the path Lervo derives
 * for it. `foreign`: something stands there, and the repository does not count it among its
 * worktrees, as after Git pruned the worktree's entry or the directory was put there by hand.
 * It may hold work, so it is never read as gone.
 */
export type AbsentWorktree = "missing" | "foreign";

/**
 * Why the worktree of a session whose launch record names `branch` cannot be found. The
 * repository's own listing decides what is a worktree; this only says what else stands there.
 */
export async function absentWorktree(
  repositoryRoot: string,
  record: { readonly branch: string },
): Promise<AbsentWorktree> {
  const made = workspacePathFor(repositoryRoot, record.branch);
  return (await stat(made).then(
    () => true,
    () => false,
  ))
    ? "foreign"
    : "missing";
}

/**
 * A working directory where no process can start and nothing can be made: a name below the
 * launch records file, which is a file whenever a session has a record. A join that answers a
 * running session whose worktree is foreign names it in its launch, so that a session host that
 * finds the session stopped meanwhile starts nothing inside the directory that stands there.
 */
export function unstartableWorktreePath(): string {
  return resolve(hostedLaunchRecordsPath(), "no-worktree");
}

/**
 * The failure of a request that needs a worktree the repository does not list, though something
 * stands at its path. Nothing is prepared in its place: a second workspace would leave whatever
 * the directory holds behind (GitHub issue 742).
 */
export function foreignWorktreeFailure(
  repositoryRoot: string,
  record: { readonly branch: string },
): CommandFailure {
  const path = workspacePathFor(repositoryRoot, record.branch);
  return new CommandFailure(
    "workspace_worktree_foreign",
    `${path} exists, but the project's repository does not list it as a worktree. ` +
      "Lervo prepares nothing in its place; restore the worktree or move the directory away.",
  );
}
