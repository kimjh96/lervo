import { posix } from "node:path";

import { optionalGitRead } from "./optional-git-read.js";

/** Commits one check follows; a commit further back is read as if it were unrelated. */
const MAXIMUM_FOLLOWED_COMMITS = 512;

/** What lies between two commits that share a first-parent line. */
export interface ChangesBetween {
  /** Every path that a commit on either side of `shared` changed. */
  paths: ReadonlySet<string>;
  /** The newest commit on the first-parent lines of both. */
  shared: string;
}

/** What the commits between two changed, as `firstParentChanges` answers it for one repository. */
export type ChangesSince = (from: string, to: string) => Promise<ChangesBetween | null>;

/** The first parent of a commit, or null for one without. */
export async function firstParent(root: string, commit: string): Promise<string | null> {
  const parents = await optionalGitRead(root, ["rev-parse", "--verify", "--quiet", `${commit}^1`]);
  return parents?.trim() || null;
}

/** Asks Git once for each two commits, for readers that kept something at the same one. */
export function rememberedFirstParentChanges(root: string): ChangesSince {
  const asked = new Map<string, Promise<ChangesBetween | null>>();
  return (from, to) => {
    const range = `${from}..${to}`;
    const changes = asked.get(range) ?? firstParentChanges(root, from, to);
    asked.set(range, changes);
    return changes;
  };
}

/**
 * Every path that the commits between `from` and `to` changed against their first parents, and the
 * commit both stand on. That is `from` itself when `to` follows it. The commit Lervo assembles for
 * a knowledge store view is made anew on each later base, so there the two stand side by side on
 * the older base. Null when they share no first-parent line, or Git could not answer.
 *
 * Git follows only the first parent of a commit that left the asked paths as that parent has them.
 * The history of paths this does not name is therefore the same from `to` as from `from`.
 */
export async function firstParentChanges(
  root: string,
  from: string,
  to: string,
): Promise<ChangesBetween | null> {
  const since = await changedAfter(root, from, to);
  if (since !== null) return { paths: since, shared: from };
  const shared = (await optionalGitRead(root, ["merge-base", from, to]))?.trim();
  if (shared === undefined || shared === "" || shared === from) return null;
  const [left, entered] = await Promise.all([
    changedAfter(root, shared, from),
    changedAfter(root, shared, to),
  ]);
  return left === null || entered === null
    ? null
    : { paths: new Set([...left, ...entered]), shared };
}

/**
 * Every path that the commits after `from`, up to and including `to`, changed against their first
 * parents; null when `from` is not on the first-parent line of `to` or Git could not answer.
 */
async function changedAfter(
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
    // A repository can have Git leave out a submodule whose commit moved. The tree holds it still.
    "--ignore-submodules=none",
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

/** Each path with every folder above it, since a folder is another object once a file in it is. */
export function withFoldersAbove(paths: ReadonlySet<string>): ReadonlySet<string> {
  const touched = new Set<string>();
  for (const path of paths)
    for (let at = path; at !== "." && !touched.has(at); at = posix.dirname(at)) touched.add(at);
  return touched;
}
