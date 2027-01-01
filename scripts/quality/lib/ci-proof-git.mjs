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
      // The text of a refusal is read below.
      env: { ...process.env, LC_ALL: "C" },
      stdio: ["ignore", "pipe", "pipe"],
      ...options,
    }).trim();

/** What Git may be given from an artifact: the full name of a commit or a tree, and never an option. */
export const isObjectName = (name) => /^[0-9a-f]{40}$/u.test(name);

const lines = (text) => text.split("\n").filter(Boolean);

/** What Git's own "no" exits with: no such commit, not an ancestor, a merge with conflicts. */
const NO = 1;
/** What GitHub answers a fetch of a commit that it no longer has. */
const GONE = "not our ref";

/** The answer of Git, or `null` for its own "no". Every other failure says nothing, so it throws. */
function answered(git, args) {
  try {
    return git(args);
  } catch (error) {
    if (error.status === NO) return null;
    throw error;
  }
}

/** Whether the checkout has `commit`. */
export const commitHere = (git, commit) =>
  answered(git, ["rev-parse", "--verify", "--quiet", `${commit}^{commit}`]) !== null;

/** Fetches `commit` by its name: `false` when GitHub has it no more. */
function fetchCommit(git, commit) {
  try {
    git(["fetch", "--quiet", "--no-tags", "origin", commit]);
    return true;
  } catch (error) {
    if (String(error.stderr).includes(GONE)) return false;
    throw error;
  }
}

/** `run` is what a ledger says of its commit: `{ revision, tree, parents }`. */
export function proofGit({ git, mainRef = "origin/main" }) {
  let mainline;
  const has = (commit) => commitHere(git, commit);
  /** Whether the commit is here, fetched by its name when it was not. */
  const fetched = (commit) => has(commit) || (fetchCommit(git, commit) && has(commit));
  /** A commit that is not here is in no commit that is. */
  const isAncestor = (commit, of) =>
    has(commit) && answered(git, ["merge-base", "--is-ancestor", commit, of]) !== null;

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
      const tree = has(run.revision)
        ? git(["rev-parse", `${run.revision}^{tree}`])
        : answered(git, ["merge-tree", "--write-tree", ...run.parents]);
      return tree !== null && lines(tree)[0] === run.tree;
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
