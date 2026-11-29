// Where a project role source is written (ADR-0674). Every checkout of a repository shares one
// agent registry, and a linked worktree reads the roles its own files lack from the main checkout,
// so a role a worktree writes only into itself is missing from every other checkout while the
// shared registry names it. A role change in a linked worktree of a Lervo repository writes to
// the main checkout instead; a single checkout writes to itself, as it always did. Only the role
// source itself, `.lervo/roles/<role-id>.json`, is written in the main checkout's files.
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import {
  readOwnRoleSource,
  removeRoleSource,
  writeRoleSource,
  type RepositoryRoleSource,
} from "@lervo/roles";

import { CommandFailure } from "./command-error-output.js";
import {
  defaultTerminalRootsPorts,
  resolveTerminalRoots,
  type TerminalRootsPorts,
} from "./terminal-roots.js";

export interface RoleSourceCheckouts {
  /** Where the role source is written: the checkout every reader of the repository resolves. */
  readonly shared: string;
  /** The checkout the command ran in; the same as `shared` outside a linked worktree. */
  readonly own: string;
}

/** Why a linked worktree has no main checkout a role change may write to. */
const UNSHARED: Readonly<Record<string, string>> = {
  linked_worktree_unregistered:
    "its main checkout is neither registered on this host nor keeps a Lervo store",
  linked_worktree_unresolved: "Git names no main checkout for it",
  worker_workspace: "it is a live worker workspace, whose changes integrate through review",
};

async function isLinkedWorktree(root: string): Promise<boolean> {
  return lstat(resolve(root, ".git")).then(
    (found) => found.isFile(),
    () => false,
  );
}

function unshared(root: string, why: string): never {
  throw new CommandFailure(
    "role_checkout_unavailable",
    `No role changes in ${root}: ${why}. A role written only here would be missing from every other checkout of the repository; change it in the main checkout instead.`,
    { root },
  );
}

/**
 * The checkouts a role change at `root` touches. A linked worktree whose main checkout is a Lervo
 * repository, registered on this host or keeping its event store, writes to the main checkout,
 * as ADR-0633 records its evidence there. A main checkout and a directory outside Git write to
 * themselves. Any other linked worktree fails with `role_checkout_unavailable` rather than writing
 * a role only it can read.
 */
export async function roleSourceCheckouts(
  root: string,
  ports: TerminalRootsPorts = defaultTerminalRootsPorts,
): Promise<RoleSourceCheckouts> {
  const roots = await resolveTerminalRoots(root, ports).catch(() => null);
  if (roots === null)
    return (await isLinkedWorktree(root))
      ? unshared(root, "its repository roots could not be resolved")
      : { shared: root, own: root };
  if (roots.reason === "linked_worktree") return { shared: roots.evidenceRoot, own: root };
  const why = UNSHARED[roots.reason];
  if (why !== undefined) unshared(root, why);
  return { shared: root, own: root };
}

/**
 * Keeps a linked worktree's own copy of a role in step with the shared source just changed. A copy
 * a worktree's commit holds wins over the main checkout's in that worktree, so a copy with the
 * bytes the shared source had before follows it: replaced with `next`, or removed when `next` is
 * null. A copy that differs is the branch's own change and stays. Returns what happened.
 */
export async function followSharedRoleSource(
  checkouts: RoleSourceCheckouts,
  roleId: string,
  previousBytes: string,
  next: RepositoryRoleSource | null,
): Promise<"none" | "followed" | "kept"> {
  if (checkouts.own === checkouts.shared) return "none";
  const copy = await readOwnRoleSource(checkouts.own, roleId);
  if (copy === null) return "none";
  if (copy.bytes !== previousBytes) return "kept";
  if (next === null) await removeRoleSource(checkouts.own, roleId);
  else await writeRoleSource(checkouts.own, next, "replace");
  return "followed";
}
