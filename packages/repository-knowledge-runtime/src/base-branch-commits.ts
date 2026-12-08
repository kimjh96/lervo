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

const MARK = "\x01";
/**
 * A commit's header in the log: a mark, then hash, parents, author, committer, and raw committer
 * date, apart by a second control byte. Git ends it with NUL and opens its paths on a new line.
 */
const HEADER =
  /^\n?\x01([0-9a-f]{40,64})\x02([0-9a-f ]*)\x02([^\x02]*)\x02([^\x02]*)\x02(\d+ [+-]\d{4})$/;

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
  // One read names every commit of the range with the paths it touched, so the paths of the
  // owner's commits cost no Git process per commit. Renames stay two paths, so both sides compare.
  // `--root` lists a root commit's paths even where `log.showRoot` is false, so it never looks like
  // a commit that changes nothing.
  const log = await git(root, [
    "log",
    "--root",
    "--reverse",
    "--date=raw",
    "--no-renames",
    "--name-only",
    "-z",
    "--format=%x01%H%x02%P%x02%ae%x02%ce%x02%cd",
    `${remote}..${local}`,
  ]);
  const lervo: LervoBaseCommit[] = [];
  const other: string[] = [];
  const paths = new Set<string>();
  let merge = false;
  let owners = false;
  let first = false;
  for (const token of log.split("\0")) {
    const header = HEADER.exec(token);
    if (header === null) {
      // A token that opens with the mark but is no header is refused, so no commit drops unread.
      if (token.startsWith(MARK) || token.startsWith(`\n${MARK}`))
        throw new Error(`Git log header not read: ${JSON.stringify(token.slice(0, 120))}`);
      // A path the current commit touched; Git opens a commit's paths with one newline.
      const path = first && token.startsWith("\n") ? token.slice(1) : token;
      first = false;
      if (owners && path !== "") paths.add(path);
      continue;
    }
    first = true;
    const [, sha, parents, author, committer, committerDate] = header;
    const single = parents!.trim().split(" ").length === 1;
    if (!single) merge = true;
    owners = !(
      single &&
      author === KNOWLEDGE_OUTPUT_COMMIT_AUTHOR.email &&
      committer === KNOWLEDGE_OUTPUT_COMMIT_AUTHOR.email
    );
    if (owners) other.push(sha!);
    else lervo.push({ sha: sha!, committerDate: committerDate! });
  }
  if (other.length === 0 || merge) return { lervo, other, landed: [] };
  // A commit of the owner's that a squash or rebase merge already landed differs from the remote's
  // copy by patch and ancestry, but not by content.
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
