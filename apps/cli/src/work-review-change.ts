// ADR-0889: the change a reviewed commit makes, as Git says it: what it adds to the default branch,
// or what it added when it landed. The rules a reviewer must judge and the lines a verdict names as
// evidence are read from it. Every failure of Git throws; none reads as an unchanged file.
import { DEFAULT_TRACKING_REF, within } from "./work-default-branch.js";
import { GitRunError, runGit } from "./workspace-base-git.js";

/** Longest one Git read of a review may take before the verdict is refused as unread. */
const REVIEW_GIT_LIMIT_MS = 30_000;
/** The remote's copy as last fetched first: a local `main` may be older or hold unpushed work. */
const TARGET_REFS = [DEFAULT_TRACKING_REF, "refs/heads/main"] as const;

/** What a commit changes: every path that differs between `base` and `commit`, old and new names. */
export interface ReviewedChange {
  readonly commit: string;
  /** A commit, or the empty tree when nothing came before. */
  readonly base: string;
  readonly paths: ReadonlySet<string>;
}

const git = (root: string, args: readonly string[], raw = false) =>
  runGit(root, args, { timeout: REVIEW_GIT_LIMIT_MS, raw });

/** Git's answer, or null when it exits 1, which these commands use only for "there is none". */
async function answerOrNone(root: string, args: readonly string[]): Promise<string | null> {
  try {
    return await git(root, args);
  } catch (error) {
    if (error instanceof GitRunError && error.code === 1) return null;
    throw error;
  }
}

const objectOf = (root: string, name: string) =>
  answerOrNone(root, ["rev-parse", "--verify", "--quiet", name]);

const emptyTree = (root: string) => git(root, ["hash-object", "-t", "tree", "/dev/null"]);

const linesOf = (text: string) => text.split("\n").filter((line) => line !== "");

/** The oldest commit of `tip`'s first-parent line that came after `commit` and holds it. */
async function broughtBy(root: string, commit: string, tip: string): Promise<string | null> {
  const range = `${commit}..${tip}`;
  const line = linesOf(await git(root, ["rev-list", "--first-parent", range]));
  const holding = new Set(linesOf(await git(root, ["rev-list", "--ancestry-path", range])));
  return line.findLast((each) => holding.has(each)) ?? null;
}

/** Where the change starts; null when nothing came before it. */
async function baseOf(root: string, commit: string): Promise<string | null> {
  let tip: string | null = null;
  for (const ref of TARGET_REFS) tip ??= await objectOf(root, `${ref}^{commit}`);
  if (tip === null) return null;
  const landed = await within(root, commit, tip);
  if (landed === null) throw new GitRunError(null, "git did not say whether the commit landed");
  if (!landed) return answerOrNone(root, ["merge-base", tip, commit]);
  const merge = await broughtBy(root, commit, tip);
  const before = merge === null ? commit : await objectOf(root, `${merge}^1`);
  // On the branch's own line the commit is its own step; a merge brought all since it branched off.
  if (before === null || before === commit) return objectOf(root, `${commit}^1`);
  return answerOrNone(root, ["merge-base", before, commit]);
}

/**
 * The change `commit` makes. Not yet on the default branch, it is everything since it left that
 * branch; on it, everything the merge that brought it added up to this commit, or the commit's own
 * step. The default branch is `main` as last fetched, else the local one; with neither, the whole
 * tree is the change.
 */
export async function readReviewedChange(root: string, commit: string): Promise<ReviewedChange> {
  const base = (await baseOf(root, commit)) ?? (await emptyTree(root));
  const names = await git(root, ["diff", "--name-only", "--no-renames", "-z", base, commit], true);
  return { commit, base, paths: new Set(names.split("\0").filter((path) => path !== "")) };
}

/** How many lines a changed file has at the commit, or before it when the change removes it. */
export async function changedFileLines(
  root: string,
  change: ReviewedChange,
  path: string,
): Promise<number> {
  const blob =
    (await objectOf(root, `${change.commit}:${path}`)) ??
    (await objectOf(root, `${change.base}:${path}`));
  if (blob === null) throw new GitRunError(null, `git shows no ${path} on either side`);
  const text = await git(root, ["cat-file", "blob", blob], true);
  return text.split("\n").length - (text === "" || text.endsWith("\n") ? 1 : 0);
}
