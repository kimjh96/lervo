import { optionalGitRead } from "./optional-git-read.js";

/** Commits one check follows; a commit further back is read as if it were unrelated. */
const MAXIMUM_FOLLOWED_COMMITS = 512;

/**
 * Whether a commit's name decides its history in this repository. A shallow clone cuts the history
 * and a replacement ref swaps a part of it, and either can change while the commit stays.
 */
export async function commitNamesItsHistory(root: string): Promise<boolean> {
  const [shallow, replaced] = await Promise.all([
    optionalGitRead(root, ["rev-parse", "--is-shallow-repository"]),
    optionalGitRead(root, ["for-each-ref", "--count=1", "--format=%(refname)", "refs/replace"]),
  ]);
  return shallow?.trim() === "false" && replaced === "";
}

/**
 * Every path that the commits after `from`, up to and including `to`, changed against their first
 * parents; null when `from` is not on the first-parent line of `to` or Git could not answer.
 *
 * Git follows only the first parent of a commit that left the asked paths as that parent has them.
 * The history of paths this set does not name is therefore the same from `to` as from `from`.
 */
export async function firstParentChanges(
  root: string,
  from: string,
  to: string,
): Promise<ReadonlySet<string> | null> {
  if (from === to) return new Set();
  // `--first-parent` alone compares a merge this way only in the Git releases that know
  // `--diff-merges`. An older one would leave the merge's changes out; naming it makes that one fail.
  const output = await optionalGitRead(root, [
    "log",
    "--first-parent",
    "--diff-merges=first-parent",
    "--no-renames",
    "--name-only",
    "-z",
    `--max-count=${MAXIMUM_FOLLOWED_COMMITS}`,
    "--format=%x01%P",
    `${from}..${to}`,
    "--",
  ]);
  if (output === null) return null;
  const changed = new Set<string>();
  let oldestParent: string | undefined;
  for (const record of output.split("\u0001").slice(1)) {
    const [parents, ...names] = record.split("\u0000");
    oldestParent = parents!.trim().split(" ")[0];
    for (const name of names) {
      const path = name.replace(/^\n/u, "");
      if (path !== "") changed.add(path);
    }
  }
  return oldestParent === from ? changed : null;
}
