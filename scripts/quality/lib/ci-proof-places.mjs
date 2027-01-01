// Where a pass has to stand to be a proof for a run (ADR-1202). The count of step 3 and the choice of
// step 4 ask this one function, so what was counted is what decides (ADR-1211).
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { isLandingBranch, isLoneBranch } from "./landing-queue.mjs";

/** Where a pass stands to the run that could take it. */
export const PASS_PLACE = { branch: "branch", main: "main", joined: "joined_head" };

const onMain = ({ head_branch: branch }) => branch === MAIN_BRANCH;
/** A run whose commit becomes one of `main`'s, or is one. */
export const reachesMain = (run) => onMain(run) || isLandingBranch(run.head_branch);

/**
 * The places whose newest pass can be a proof for a run of `head` on `branch`, each with
 * `holds(run)`: whether a run stands there. `tested`: `{ revision, tree, parents }` of what the run
 * tests. `git`: from `proofGit`.
 */
export function proofPlaces({ git, branch, head, tested }) {
  const base = git.mainBase(tested);
  /** Whether `main` has the tree of `run` at or below `base`. */
  const below = ({ head_sha: commit, head_branch: from }) =>
    git.isAncestor(commit, base) || (isLoneBranch(from) && git.mergedAlone(commit, base));
  const places = [
    {
      place: PASS_PLACE.main,
      holds: (run) => reachesMain(run) && base !== null && below(run),
    },
  ];
  if (isLandingBranch(branch))
    for (const joined of git.joinedHeads(head))
      places.push({ place: PASS_PLACE.joined, holds: (run) => run.head_sha === joined });
  else if (branch !== MAIN_BRANCH)
    places.push({ place: PASS_PLACE.branch, holds: (run) => run.head_branch === branch });
  return places;
}
