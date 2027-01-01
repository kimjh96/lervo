// What the function shadow asks of Git (ADR-1183, step 3): the commits and trees that runs tested,
// and which of them hold which.
import { execFileSync } from "node:child_process";

/** Runs Git and answers its text, without the last line break. */
export const gitIn =
  (root) =>
  (args, options = {}) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      ...options,
    }).trim();

const lines = (text) => text.split("\n").filter(Boolean);

/** `run` is what a ledger says of its commit: `{ revision, tree, parents }`. */
export function proofGit({ git, mainRef = "origin/main" }) {
  let mainline;
  const succeeds = (args) => {
    try {
      git(args);
      return true;
    } catch {
      return false;
    }
  };
  const has = (commit) => succeeds(["cat-file", "-e", `${commit}^{commit}`]);
  /** Whether the commit is here, fetched by its name when it was not. */
  const fetched = (commit) =>
    has(commit) || (succeeds(["fetch", "--quiet", "--no-tags", "origin", commit]) && has(commit));
  const isAncestor = (commit, of) => succeeds(["merge-base", "--is-ancestor", commit, of]);

  /** The commits from `tip` down to `main`, newest first, each with its parents, and the one of `main`. */
  function aboveMain(tip) {
    mainline ??= new Set(lines(git(["rev-list", "--first-parent", mainRef])));
    const above = [];
    for (const line of lines(git(["rev-list", "--first-parent", "--parents", tip]))) {
      const [commit, ...parents] = line.split(" ");
      if (mainline.has(commit)) return { base: commit, above };
      above.push({ commit, parents });
    }
    return { base: null, above };
  }

  return {
    /** Whether the tree that `run` tested can be had again, with its commits here. */
    reaches(run, head) {
      fetched(head);
      if (!has(run.revision) && !(run.parents.length === 2 && run.parents.every(fetched)))
        return false;
      try {
        const tree = has(run.revision)
          ? git(["rev-parse", `${run.revision}^{tree}`])
          : git(["merge-tree", "--write-tree", ...run.parents]);
        return lines(tree)[0] === run.tree;
      } catch {
        return false;
      }
    },
    fetched,
    /** The commit of `main` that `run` stands on, or `null`. */
    mainBase: (run) => aboveMain(has(run.revision) ? run.revision : run.parents[0]).base,
    /** The heads that a landing joined on `main`. */
    joinedHeads: (landingHead) =>
      aboveMain(landingHead).above.flatMap(({ parents }) => parents.slice(1)),
    isAncestor,
  };
}
