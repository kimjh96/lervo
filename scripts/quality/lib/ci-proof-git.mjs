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
  let mergedFrom;
  const has = (commit) => commitHere(git, commit);
  /** Whether the commit is here, fetched by its name when it was not. */
  const fetched = (commit) => has(commit) || (fetchCommit(git, commit) && has(commit));
  /** A commit that is not here is in no commit that is. */
  const isAncestor = (commit, of) =>
    has(commit) && answered(git, ["merge-base", "--is-ancestor", commit, of]) !== null;

  const treeOf = (commit) => git(["rev-parse", `${commit}^{tree}`]);

  /** The commits that the first-parent line of `tip` has, newest first, each with its parents. */
  const firstParents = (tip) =>
    lines(git(["rev-list", "--first-parent", "--parents", tip])).map((line) => {
      const [commit, ...parents] = line.split(" ");
      return { commit, parents };
    });

  /** Reads the line of `main` once: its commits, and each by the parents it joined. */
  function readMainline() {
    if (mainline) return;
    const commits = firstParents(mainRef);
    mainline = new Set(commits.map(({ commit }) => commit));
    mergedFrom = new Map(commits.map(({ commit, parents }) => [parents.join(" "), commit]));
  }

  /**
   * Whether `main`, at or below its commit `base`, took the head that the landing `commit` joined. Such
   * a landing checks a commit that never reaches `main`, and the merge of the head's own pull request
   * gives `main` the same parents and the same tree (ADR-1214).
   */
  function mergedAlone(commit, base) {
    if (!fetched(commit)) return false;
    readMainline();
    const [, ...parents] = git(["rev-list", "--parents", "--max-count=1", commit]).split(" ");
    const merge = mergedFrom.get(parents.join(" "));
    return merge !== undefined && isAncestor(merge, base) && treeOf(merge) === treeOf(commit);
  }

  /** The commits from `tip` down to `main`, newest first, each with its parents, and the one of `main`. */
  function aboveMain(tip) {
    readMainline();
    const above = [];
    for (const { commit, parents } of firstParents(tip)) {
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
        ? treeOf(run.revision)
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
    mergedAlone,
  };
}
