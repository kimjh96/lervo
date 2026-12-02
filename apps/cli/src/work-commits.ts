// What Git says of a commit an agent names to `lervo work` (ADR-0700). The rules trust the commit
// they are given, so a made-up or repeated one must never reach them as something new.
import { runGit } from "./workspace-base-git.js";

/** The most entries of a worktree's own `HEAD` reflog one look reads, newest first. */
const REFLOG_ENTRIES = 500;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/u;
const COMMIT = /^[a-f0-9]{40,64}$/u;

/** The full ID of a commit of this repository, or null when nothing here has that name. */
export async function commitNamed(root: string, name: string): Promise<string | null> {
  if (!NAME.test(name)) return null;
  const found = await runGit(root, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`]).catch(
    () => "",
  );
  return COMMIT.test(found) ? found : null;
}

/** Whether the commit is not a merge and changes files. */
async function changesFiles(root: string, commit: string): Promise<boolean> {
  const [, ...parents] = (await runGit(root, ["rev-list", "--parents", "-n1", commit])).split(" ");
  if (parents.length > 1) return false;
  const files = await runGit(root, [
    "diff-tree",
    "--no-commit-id",
    "--name-only",
    "--root",
    "-r",
    commit,
  ]);
  return files !== "";
}

const treeOf = (root: string, commit: string) =>
  runGit(root, ["rev-parse", "--verify", "--quiet", `${commit}^{tree}`]);

/** Whether two commits hold the same files; true when Git cannot say. */
const sameTree = async (root: string, left: string, right: string) =>
  Promise.all([treeOf(root, left), treeOf(root, right)]).then(
    ([one, other]) => one === other,
    () => true,
  );

const ancestor = (root: string, older: string, newer: string) =>
  runGit(root, ["merge-base", "--is-ancestor", older, newer]).then(
    () => true,
    () => false,
  );

/**
 * Whether a result's commit brings something that no earlier result of the record did. One that
 * was given before, that an earlier one already holds, whose files are those of an earlier one, or
 * that changes no file brings nothing. What Git cannot read brings nothing either.
 */
export async function bringsNewWork(
  root: string,
  commit: string,
  earlier: readonly string[],
): Promise<boolean> {
  try {
    if (!(await changesFiles(root, commit))) return false;
    const tree = await treeOf(root, commit);
    for (const before of earlier) {
      if (before === commit || (await ancestor(root, commit, before))) return false;
      if ((await treeOf(root, before).catch(() => null)) === tree) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether this worktree made a commit that changes files since then. Its own `HEAD` reflog says who
 * made a commit: one that came by a merge, a pull, or a checkout was made elsewhere.
 */
export async function committedSince(worktree: string, sinceMs: number): Promise<boolean> {
  const log = await runGit(worktree, [
    "log",
    "--walk-reflogs",
    "--date=unix",
    "--format=%H%x00%gs%x00%gd",
    `-n${REFLOG_ENTRIES}`,
    "HEAD",
  ]).catch(() => "");
  const entries = log
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [commit = "", subject = "", selector = ""] = line.split("\0");
      return {
        commit,
        subject,
        at: Number(/@\{(\d+)\}$/u.exec(selector)?.[1] ?? Number.NaN) * 1000,
      };
    });
  for (const [index, { commit, subject, at }] of entries.entries()) {
    // Newest first. The reflog keeps whole seconds, so a commit of that same second does not
    // count: one commit must never be new twice.
    if (!(at > sinceMs)) return false;
    const made = /^commit(?: \((amend|initial)\))?:/u.exec(subject);
    if (made === null) continue;
    if (made[1] === "amend") {
      // An amended commit is new only with other files than the one whose place it took.
      const replaced = entries[index + 1]?.commit;
      if (replaced === undefined || (await sameTree(worktree, commit, replaced))) continue;
    }
    if (await changesFiles(worktree, commit).catch(() => false)) return true;
  }
  return false;
}
