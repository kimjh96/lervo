// Where a knowledge store move reads a repository from (ADR-0933): its base branch and the commit
// there, also in a repository with no remote or no commit yet, and whether its forge holds
// anything the move needs. A forge is asked only then, so a host without `gh` can still move.
import { devNull } from "node:os";
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

import { repositoryBaseBranch, repositoryCommittable } from "./checkout-base-branch.js";
import {
  KNOWLEDGE_PUBLICATION_BRANCH,
  type KnowledgeStoreMigrationForge,
  type KnowledgeStoreMigrationPullRequest,
} from "./knowledge-store-migration-forge.js";
import { fetchBaseRevision, remoteHeadBranch } from "./knowledge-store-migration-git.js";

const execute = promisify(execFile);
const REMOTE_TIMEOUT_MS = 60_000;
/** What Git names a new repository's branch when nothing else does. */
const UNNAMED_BASE_BRANCH = "main";

async function git(root: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execute("git", ["-C", root, ...args], {
      timeout: REMOTE_TIMEOUT_MS,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return stdout.trim();
  } catch {
    return null;
  }
}

/**
 * Whether the folder is in no Git repository, so it has no base branch to read. Only Git's own
 * answer counts: a Git that did not run or did not finish says nothing about the folder.
 */
export async function folderOutsideGit(root: string): Promise<boolean> {
  try {
    await execute("git", ["-C", root, "rev-parse", "--git-dir"], {
      timeout: REMOTE_TIMEOUT_MS,
      env: { ...process.env, LC_ALL: "C" },
    });
    return false;
  } catch (error) {
    return String((error as { stderr?: unknown }).stderr ?? "").includes("not a git repository");
  }
}

export async function repositoryHasRemote(root: string, remote: string): Promise<boolean> {
  return (await git(root, ["remote", "get-url", remote])) !== null;
}

/** Whether the remote holds a branch, any one without `branch`; null when it cannot be read. */
export async function remoteHoldsBranch(
  root: string,
  remote: string,
  branch?: string,
): Promise<boolean | null> {
  const listed = await git(root, [
    "ls-remote",
    "--heads",
    remote,
    ...(branch === undefined ? [] : [`refs/heads/${branch}`]),
  ]);
  return listed === null ? null : listed !== "";
}

/**
 * The branch a move reads: the remote's default as the clone recorded it, else a local `main` or
 * `master`, else the checked-out branch, which is then the only line of work.
 */
export async function migrationBaseBranch(root: string, remote: string): Promise<string> {
  return (
    (await remoteHeadBranch(root, remote)) ??
    (await repositoryBaseBranch(root)) ??
    ((await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])) || UNNAMED_BASE_BRANCH)
  );
}

export interface KnowledgeStoreMigrationBase {
  /** A commit, or Git's empty tree for a repository that has no commit anywhere yet. */
  revision: string;
  /** The checkout's own branch, not its remote's copy. */
  local: boolean;
}

/** The revision a move reads `branch` at. */
export async function migrationBaseRevision(
  root: string,
  remote: string,
  branch: string,
): Promise<KnowledgeStoreMigrationBase> {
  if (
    !(await repositoryCommittable(root)) &&
    (!(await repositoryHasRemote(root, remote)) ||
      (await remoteHoldsBranch(root, remote)) === false)
  ) {
    const empty = await git(root, ["hash-object", "-t", "tree", devNull]);
    if (empty !== null) return { revision: empty, local: true };
  }
  return fetchBaseRevision(root, remote, branch);
}

/**
 * The open publication pull requests. A remote without the publication branch has none, since a
 * pull request closes with its branch; one Git cannot read leaves the question to the forge.
 */
export async function openPublicationPullRequests(input: {
  repositoryRoot: string;
  remote: string;
  forge: KnowledgeStoreMigrationForge;
}): Promise<KnowledgeStoreMigrationPullRequest[]> {
  const { repositoryRoot, remote, forge } = input;
  if (!(await repositoryHasRemote(repositoryRoot, remote))) return [];
  if ((await remoteHoldsBranch(repositoryRoot, remote, KNOWLEDGE_PUBLICATION_BRANCH)) === false)
    return [];
  return forge.openPullRequests(KNOWLEDGE_PUBLICATION_BRANCH);
}
