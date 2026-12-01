// Commits a push would drop that its worktree never had (Lervo ADE coordination, "Branch
// claims"): the remote-tracking branch's commits the pushed commit lacks, less every commit this
// worktree's HEAD ever held. What remains came from elsewhere, such as another conversation.
import { trackingTip } from "./branch-claim-snapshot.js";
import { runGit } from "./workspace-base-git.js";

/** The most reflog entries a check reads from one worktree. */
const REFLOG_ENTRIES = 2000;
/** The most dropped commits a check lists; a refusal names the first few and counts the rest. */
const DROPPED_COMMITS = 200;

/** The commits `HEAD` held in `worktree`, newest first. A Git failure throws. */
export async function worktreeHeadHistory(worktree: string): Promise<string[]> {
  const output = await runGit(worktree, [
    "reflog",
    "show",
    "--format=%H",
    `-n${REFLOG_ENTRIES}`,
    "HEAD",
  ]);
  return output.split("\n").filter(Boolean);
}

/**
 * The commits between `before` and `after` that `after` dropped and that `directory`'s worktree
 * never had, newest first: reachable from `before`, not from `after`, and not from any commit the
 * worktree's `HEAD` ever held. A rebase of the worktree's own commits drops none of them, since
 * the worktree held them; a commit another worktree made and pushed is dropped.
 */
export async function foreignDroppedCommits(input: {
  readonly directory: string;
  readonly before: string;
  readonly after: string | null;
}): Promise<string[]> {
  const history = await worktreeHeadHistory(input.directory);
  const excluded = [input.after, ...history].filter((commit) => commit !== null);
  const output = await runGit(input.directory, [
    "rev-list",
    `--max-count=${DROPPED_COMMITS}`,
    input.before,
    ...excluded.map((commit) => `^${commit}`),
  ]);
  return output.split("\n").filter(Boolean);
}

/**
 * The commits a push of `sourceCommit` to `remote`'s `branch` would drop that its worktree never
 * had, judged against the remote-tracking branch as this host last fetched it. None when the
 * remote is unknown, the remote-tracking branch does not exist, or the push deletes the branch.
 */
export async function droppedByPush(input: {
  readonly directory: string;
  readonly remote: string | null;
  readonly branch: string;
  readonly sourceCommit: string | null;
}): Promise<string[]> {
  if (input.remote === null || input.sourceCommit === null) return [];
  const tracking = await trackingTip(input.directory, input.remote, input.branch);
  if (tracking === null || tracking === input.sourceCommit) return [];
  return foreignDroppedCommits({
    directory: input.directory,
    before: tracking,
    after: input.sourceCommit,
  });
}

/**
 * The conversation worktree among `worktrees` whose `HEAD` held one of `commits`, so a refusal
 * can name where a dropped commit was made; null when none did.
 */
export async function worktreeThatMade(
  commits: readonly string[],
  worktrees: readonly string[],
): Promise<string | null> {
  const wanted = new Set(commits);
  for (const worktree of worktrees) {
    // Another worktree Lervo cannot read only goes unnamed.
    const history = await worktreeHeadHistory(worktree).catch(() => []);
    if (history.some((commit) => wanted.has(commit))) return worktree;
  }
  return null;
}
