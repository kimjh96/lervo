// Whether retiring may delete a hosted workspace's branch (Lervo ADE sessions, "Retiring a
// workspace"): only when nothing on it is missing from the owner's default branch or its upstream.
import { runGit } from "./workspace-base-git.js";
import { defaultBranchOf, trackingRef } from "./workspace-base.js";

const isAncestor = (root: string, commit: string, of: string) =>
  runGit(root, ["merge-base", "--is-ancestor", commit, of]).then(
    () => true,
    () => false,
  );

/** The commits of `tip` missing from `against` whose patch it holds all the same, by `git cherry`. */
async function copiesIn(root: string, against: string, tip: string) {
  const lines = (await runGit(root, ["cherry", against, tip])).split("\n");
  return lines.filter((line) => line.startsWith("- ")).map((line) => line.slice(2).trim());
}

/**
 * Whether the default branch already holds every change of `branch`. The branch's tip must be in
 * the local default branch or its upstream, or every commit that neither holds must be a copy:
 * one whose patch either of them also holds, such as a knowledge commit a workspace replayed at its
 * start before ADR-0704, or work a repository lands by cherry-pick. A merge counts as work, because its
 * change has no patch to compare. A commit made in the workspace, even by Lervo, keeps the branch.
 */
export async function branchMergedIntoDefault(root: string, branch: string): Promise<boolean> {
  return tipMergedIntoDefault(root, `refs/heads/${branch}`);
}

/** The same rule for any commit or ref, such as a worktree's detached `HEAD`. */
export async function tipMergedIntoDefault(root: string, tip: string): Promise<boolean> {
  const { ref: local, upstream } = await defaultBranchOf(root);
  if (await isAncestor(root, tip, local)) return true;
  const holders = [local];
  if (upstream !== null) {
    const remote = trackingRef(upstream);
    const present = await runGit(root, ["rev-parse", "--verify", "--quiet", remote]).then(
      () => true,
      () => false,
    );
    if (present) {
      if (await isAncestor(root, tip, remote)) return true;
      holders.push(remote);
    }
  }
  // Without what either holds: a local default branch far ahead of its upstream is no work of `tip`.
  const missing = [tip, "--not", ...holders];
  if ((await runGit(root, ["rev-list", "--merges", ...missing])) !== "") return false;
  const ahead = (await runGit(root, ["rev-list", ...missing])).split("\n");
  const copies = new Set<string>();
  for (const holder of holders)
    for (const commit of await copiesIn(root, holder, tip)) copies.add(commit);
  return ahead.every((commit) => commit === "" || copies.has(commit));
}
