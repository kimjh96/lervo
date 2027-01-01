// Finds each failed test file and the passes that step 4 could have used as its proof (ADR-1183,
// step 3). GitHub, the ledgers, and Git arrive as ports.
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { isLandingBranch } from "./landing-queue.mjs";

/** How many earlier or later runs one search opens; each costs about eight GitHub requests. */
const MAXIMUM_OPENED = 24;

/** Where a pass stands to the failure. */
export const PASS_PLACE = { branch: "branch", main: "main", joined: "joined_head" };

/** Why nothing can be said of a failure, or of one pass. */
export const PROOF_UNKNOWN = {
  treeGone: "tree_gone",
  noPass: "no_pass_found",
  notTried: "tree_not_tried",
  failsThere: "does_not_pass_there",
  unrecorded: "functions_unrecorded",
  notRepaired: "no_repair_seen",
};

const FAILED = "failure";
const onMain = ({ head_branch: branch }) => branch === MAIN_BRANCH;
/** A run whose commit becomes one of `main`'s, or is one. */
const reachesMain = (run) => onMain(run) || isLandingBranch(run.head_branch);

export const failureId = (run, file) => `${run.id}.${run.run_attempt}:${file}`;

/**
 * `runs`: ended runs, newest first. `ledgers.read(run)`: what one tested, or `null`. `git`: from
 * `proofGit`.
 */
export function createFailureFinder({ runs, ledgers, git }) {
  /** The newest of `candidates` in which `file` passed on another tree than `tree`, or `null`. */
  async function passIn(candidates, file, tree) {
    let opened = 0;
    for (const run of candidates) {
      if (opened === MAXIMUM_OPENED) return null;
      const tested = await ledgers.read(run);
      // A push that took a landing's pass tested nothing itself.
      if (tested !== null) opened += 1;
      if (tested?.tree && tested.tree !== tree && tested.files.get(file)?.result === "passed")
        return { run, tested };
    }
    return null;
  }

  /** The runs that had ended when `failed` was planned. */
  const before = (failed) =>
    runs.filter((run) => Date.parse(run.updated_at) < Date.parse(failed.created_at));

  /** Each group of runs of which the newest pass is a proof that step 4 could use. */
  function placesOf(failed, tested) {
    const earlier = before(failed);
    const base = git.mainBase(tested);
    const places = [
      {
        place: PASS_PLACE.main,
        runs: earlier.filter(
          (run) => reachesMain(run) && base !== null && git.isAncestor(run.head_sha, base),
        ),
      },
    ];
    if (isLandingBranch(failed.head_branch))
      for (const head of git.joinedHeads(failed.head_sha))
        places.push({
          place: PASS_PLACE.joined,
          runs: earlier.filter((run) => run.head_sha === head),
        });
    else if (!onMain(failed))
      places.push({
        place: PASS_PLACE.branch,
        runs: earlier.filter((run) => run.head_branch === failed.head_branch),
      });
    return places;
  }

  async function passesOf(failed, tested, file) {
    const passes = new Map();
    for (const { place, runs: candidates } of placesOf(failed, tested)) {
      const found = await passIn(candidates, file, tested.tree);
      if (found === null || passes.has(found.tested.tree)) continue;
      const { run, tested: passed } = found;
      passes.set(passed.tree, {
        place,
        run: run.id,
        head: run.head_sha,
        ...treeOf(passed),
        runtime: passed.runtime,
      });
    }
    return [...passes.values()];
  }

  return {
    /** The failed runs, oldest first, so that a sweep that stops early leaves the newest. */
    failedRuns: () => runs.filter(({ conclusion }) => conclusion === FAILED).toReversed(),

    /**
     * One entry for each test file that failed in the run `failed`; `null` when the run left no
     * ledger that names its tree, so that nothing can be said of its tests.
     */
    async failuresOf(failed) {
      const tested = await ledgers.read(failed);
      if (!tested?.tree) return null;
      const files = [...tested.files].filter(([, { result }]) => result === "failed");
      if (files.length === 0) return [];
      const reached = git.reaches(tested, failed.head_sha);
      const landing = isLandingBranch(failed.head_branch);
      const entries = [];
      for (const [file, { failures }] of files)
        entries.push({
          id: failureId(failed, file),
          file,
          run: failed.id,
          branch: failed.head_branch,
          head: failed.head_sha,
          at: failed.created_at,
          ...treeOf(tested),
          runtime: tested.runtime,
          failures,
          // A later pass is a repair only where everything that failed is still inside.
          holds: !reached ? [] : landing ? git.joinedHeads(failed.head_sha) : [failed.head_sha],
          passes: reached ? await passesOf(failed, tested, file) : [],
          ...(reached ? {} : { unknown: PROOF_UNKNOWN.treeGone }),
        });
      return entries;
    },

    /** The first later run found in which the file passes with the failed change inside, or `null`. */
    async repairOf(entry) {
      const later = runs.filter(
        (run) =>
          run.id > entry.run &&
          ((!reachesMain({ head_branch: entry.branch }) && run.head_branch === entry.branch) ||
            (reachesMain(run) &&
              entry.holds.length > 0 &&
              git.fetched(run.head_sha) &&
              entry.holds.every(
                (head) => git.fetched(head) && git.isAncestor(head, run.head_sha),
              ))),
      );
      const found = await passIn(later.toReversed(), entry.file, entry.tree);
      return found === null ? null : { run: found.run.id, head: found.run.head_sha };
    },
  };
}

const treeOf = ({ revision, tree, parents }) => ({ revision, tree, parents });
