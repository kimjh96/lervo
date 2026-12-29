// ADR-1020: whether a branch still carries the work of a commit. A line of that commit which the
// branch lacks was corrected there only when it does: one that was moved off the commit, or made
// anew under its name, lacks the line too, and the work may stand elsewhere.
import { refSteps, turnGit } from "./terminal-turn-git.js";

/**
 * The steps of a branch's reflog that keep what the branch held, or rewrite it: Git's own words for
 * a commit and an amend, a merge, a pull, a picked, reverted or mailed commit, and a rebase. Any
 * other step, such as `reset: moving to` and `branch: Reset to`, may have left the work behind.
 */
const CARRYING_STEP = /^(?:commit|merge|pull|cherry-pick|revert|am|rebase)\b/u;

/** A branch by its full ref, and the tip of it that was read. */
export interface BranchTip {
  readonly ref: string;
  readonly tip: string;
}

/**
 * Those of `commits` that the commit `head` does not contain. One Git no longer has is among them:
 * nothing shows that `head` holds it. Throws when Git does not say.
 */
export async function commitsOutside(
  root: string,
  head: string,
  commits: readonly string[],
  deadlineAt: number,
): Promise<string[]> {
  const listed = async (...range: string[]) => {
    const args = ["rev-list", "--ignore-missing", ...range];
    return new Set((await turnGit(root, args, deadlineAt)).split("\n"));
  };
  const [outside, held] = await Promise.all([
    listed(...commits, "--not", head),
    listed("--no-walk", ...commits),
  ]);
  return commits.filter((commit) => outside.has(commit) || !held.has(commit));
}

/**
 * Those of `commits` whose work the branch no longer carries, as far as Git shows: its tip does not
 * hold them, and no unbroken run of carrying steps leads from them to it. Throws when Git does not
 * say what the tip holds or which steps led to it.
 */
export async function uncarriedCommits(
  root: string,
  { ref, tip }: BranchTip,
  commits: readonly string[],
  deadlineAt: number,
): Promise<Set<string>> {
  const lost = new Set(await commitsOutside(root, tip, commits, deadlineAt));
  if (lost.size === 0) return lost;
  // Newest first; a branch whose steps Git does not keep shows none.
  for (const { hash, subject } of await refSteps(root, ref, deadlineAt)) {
    lost.delete(hash);
    if (!CARRYING_STEP.test(subject)) break;
  }
  return lost;
}
