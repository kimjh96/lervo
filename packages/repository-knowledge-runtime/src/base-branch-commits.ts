// ADR-0704: what a checkout's base branch holds beyond its remote copy. Lervo keeps the base
// branch at the remote base plus its own unpublished commits, so anything else there is the
// owner's, and Lervo neither commits on top of it nor moves the branch past it.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { KNOWLEDGE_OUTPUT_COMMIT_AUTHOR } from "./knowledge-output-commit.js";

const execute = promisify(execFile);

async function git(root: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execute("git", ["-C", root, ...args], {
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return stdout;
}

/** A commit Lervo made on the base branch, as a replay needs it. */
export interface LervoBaseCommit {
  readonly sha: string;
  /** Raw committer date (`<epoch> <zone>`), so a replay of the same input yields the same commit. */
  readonly committerDate: string;
}

export interface BaseBranchCommits {
  /** Lervo's own commits in `remote..local`, oldest first: non-merge, authored and committed by `Lervo Knowledge`. */
  readonly lervo: readonly LervoBaseCommit[];
  /**
   * Every other commit there, oldest first, unless the remote already holds its change by content:
   * every path those commits touched has the same bytes on both. A merge always counts, because its
   * change has no single patch to compare.
   */
  readonly other: readonly string[];
  /** The other commits whose change the remote already holds, which a move may drop. */
  readonly landed: readonly string[];
}

/**
 * Splits `remote..local` into Lervo's commits and the rest. Throws when Git cannot read the range,
 * so a caller never mistakes an unread branch for one that holds only Lervo's work.
 */
export async function baseBranchCommits(
  root: string,
  remote: string,
  local: string,
): Promise<BaseBranchCommits> {
  const log = await git(root, [
    "log",
    "--reverse",
    "--date=raw",
    "--format=%H%x00%P%x00%ae%x00%ce%x00%cd",
    `${remote}..${local}`,
  ]);
  const lervo: LervoBaseCommit[] = [];
  const other: string[] = [];
  let merge = false;
  for (const line of log.split("\n")) {
    if (line.trim() === "") continue;
    const [sha, parents, author, committer, committerDate] = line.split("\0");
    const single = parents!.trim().split(" ").length === 1;
    if (!single) merge = true;
    if (
      single &&
      author === KNOWLEDGE_OUTPUT_COMMIT_AUTHOR.email &&
      committer === KNOWLEDGE_OUTPUT_COMMIT_AUTHOR.email
    )
      lervo.push({ sha: sha!, committerDate: committerDate ?? "" });
    else other.push(sha!);
  }
  if (other.length === 0 || merge) return { lervo, other, landed: [] };
  // A commit of the owner's that a squash or rebase merge already landed differs from the remote's
  // copy by patch and ancestry, but not by content.
  const paths = new Set<string>();
  for (const sha of other)
    for (const path of (
      await git(root, ["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", sha])
    ).split("\0"))
      if (path !== "") paths.add(path);
  // Commits that change nothing leave nothing to lose.
  if (paths.size === 0) return { lervo, other: [], landed: other };
  const same = await git(root, ["diff", "--quiet", "--no-renames", remote, local, "--", ...paths])
    .then(() => true)
    .catch((error: unknown) => {
      // Git exits 1 for a difference; any other failure is an error, never an answer.
      if ((error as { code?: unknown }).code === 1) return false;
      throw error;
    });
  return same ? { lervo, other: [], landed: other } : { lervo, other, landed: [] };
}
