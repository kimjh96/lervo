// A second answer when GitHub calls a head a conflict (ADR-1083). Two commits can have several merge
// bases: Git merges with all of them, and GitHub reports conflicts that only one of them gives. Git
// then makes the merge here, and GitHub's API writes exactly that tree on the branch.
import { fetchMissing } from "./landing-git-objects.mjs";

const SUBMODULE_MODE = "160000";
const DELETED_MODE = "000000";
/** What the merge commit says about how it was made. */
const MADE_BY_GIT = "GitHub reported a conflict here. Git merges the two without one (ADR-1083).";

/** Git could not answer. That says nothing about the head, so the step is taken again later. */
export class LandingGitError extends Error {
  constructor([command], stderr) {
    super(`git ${command}: ${stderr.trim()}`);
  }
}

function runner(git) {
  return (...args) => {
    const { status, stdout, stderr } = git(args);
    if (status !== 0) throw new LandingGitError(args, stderr);
    return stdout;
  };
}

/** The paths in which the trees of `from` and `to` differ, with the mode and object `to` has. */
function changedEntries(run, from, to) {
  const fields = run("diff-tree", "-r", "-z", "--no-renames", from, to).split("\0");
  const entries = new Map();
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [, mode, , sha] = fields[index].split(" ");
    entries.set(fields[index + 1], { mode, sha });
  }
  return entries;
}

/** The entries GitHub's tree API needs to turn the tree of `tip` into `tree`. */
function treeChanges(run, { tip, head, tree }) {
  const againstHead = changedEntries(run, head, tree);
  return [...changedEntries(run, tip, tree)].map(([path, { mode, sha }]) => {
    if (mode === DELETED_MODE) return { path, mode: "100644", type: "blob", sha: null };
    const type = mode === SUBMODULE_MODE ? "commit" : "blob";
    // GitHub has what `head` has at this path. Text merged from both sides exists only here.
    if (!againstHead.has(path)) return { path, mode, type, sha };
    return { path, mode, type, content: run("cat-file", "blob", sha) };
  });
}

/** The tree of Git's merge of `head` into `tip`, or null when they conflict. */
function mergedTree(git, tip, head) {
  const args = ["merge-tree", "--write-tree", "--no-messages", tip, head];
  const { status, stdout, stderr } = git(args);
  if (status === 1) return null;
  if (status !== 0) throw new LandingGitError(args, stderr);
  return stdout.trim();
}

/** The first of `commits` that `head` conflicts with when Git merges the two alone, or null. */
export function firstConflict({ git, head, commits }) {
  fetchMissing({ git, run: runner(git), commits: [head, ...commits] });
  return commits.find((commit) => mergedTree(git, commit, head) === null) ?? null;
}

/**
 * Merges `head` into `branch` with Git, for a head GitHub calls a conflict. Answers `joined`,
 * `conflicts` when Git finds a conflict too, or `changed` when GitHub made another tree of Git's
 * merge; the branch then stays as it was.
 */
export async function mergeWithGit({ git, api, repository, branch, head, message }) {
  const at = (path) => `repos/${repository}/${path}`;
  const tip = (await api(at(`git/ref/heads/${branch}`))).object.sha;
  const run = runner(git);
  fetchMissing({ git, run, commits: [tip, head] });
  const tree = mergedTree(git, tip, head);
  if (tree === null) return "conflicts";
  const post = (path, body) => api(at(path), { method: "POST", body });
  const changes = treeChanges(run, { tip, head, tree });
  // Without a change GitHub has the tree already, and it takes no empty list.
  if (changes.length > 0) {
    const written = await post("git/trees", { base_tree: tip, tree: changes });
    // Text that is not UTF-8 would arrive changed.
    if (written.sha !== tree) return "changed";
  }
  const commit = await post("git/commits", {
    message: `${message}\n\n${MADE_BY_GIT}`,
    tree,
    parents: [tip, head],
  });
  await api(at(`git/refs/heads/${branch}`), { method: "PATCH", body: { sha: commit.sha } });
  return "joined";
}
