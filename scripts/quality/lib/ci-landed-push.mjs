// Whether a push to `main` may take the pass of the landing that made it (ADR-1187).
// The landing verified exactly this tree minutes before, so the push runs nothing again. What its
// selection cannot see is left to the whole suite, which runs on the first push after six hours.
import { PAGE_SIZE } from "./ci-github-rest.mjs";
import { CODE_QUALITY_WORKFLOW } from "./ci-main-moved-head-runs.mjs";
import { WHOLE_MAIN_INTERVAL_MS, wholeMainRuns } from "./ci-main-whole-run.mjs";
import { RELEASE_CANDIDATE_BRANCHES } from "./ci-release-metadata.mjs";
import { CODE_QUALITY_PATH, isVerifiedOwnRun } from "./ci-reuse-receipts.mjs";
import { landingGitHub } from "./landing-github.mjs";
import { isLandingBranch, queueOf } from "./landing-queue.mjs";

/** The receipt a passed landing leaves for the tree it verified. */
export const landingReceipt = (tree) => `lervo-ci-landing-${tree}`;

/** Why a push verifies itself. */
export const WHOLE_REASON = {
  due: "whole_run_due",
  headAwaitsMain: "head_awaits_main",
  candidateFailed: "candidate_failed",
  rerun: "rerun",
  mainRed: "main_red",
  notLanded: "tree_not_landed",
  unread: "landing_unread",
};
/**
 * The reasons that only a run of every test answers, so it runs them even for a change of
 * documentation alone. The other two ask for no more than the push's own change.
 */
const FORCED = new Set([
  WHOLE_REASON.due,
  WHOLE_REASON.headAwaitsMain,
  WHOLE_REASON.candidateFailed,
  WHOLE_REASON.rerun,
  WHOLE_REASON.mainRed,
]);

const whole = (reason, detail) => ({
  status: "whole",
  reason,
  forced: FORCED.has(reason),
  ...(detail === undefined ? {} : { detail }),
});

/** The run of the landing that passed on `tree`, or null. */
async function landingRunOf({ api, repository, tree }) {
  const name = landingReceipt(tree);
  const { artifacts } = await api(`repos/${repository}/actions/artifacts?name=${name}`);
  for (const { name: found, workflow_run: source } of artifacts) {
    if (found !== name || !Number.isSafeInteger(source?.id)) continue;
    const run = await api(`repos/${repository}/actions/runs/${source.id}`);
    if (isVerifiedOwnRun(run, repository) && run.event === "pull_request" && landed(run))
      return run.id;
  }
  return null;
}

const landed = ({ head_branch: branch }) => isLandingBranch(branch);

/** The newest whole run of `main`, or null when it did not pass or is as old as the interval. */
async function recentWholeRun({ api, repository, now }) {
  const [newest] = await wholeMainRuns(api, repository);
  if (!newest) return null;
  const run = await api(`repos/${repository}/actions/runs/${newest.id}`);
  const recent = now - Date.parse(run.created_at) < WHOLE_MAIN_INTERVAL_MS;
  return recent && run.path === CODE_QUALITY_PATH && run.conclusion === "success" ? run : null;
}

/** How release preparation starts the check of the candidate it made. */
const CANDIDATE_CHECK_EVENT = "workflow_dispatch";

/**
 * Whether a release candidate failed its own whole run since `main` passed its last one. Each push
 * prepares the next candidate, so a break the selections missed would fail one after another. Only
 * the run that preparation dispatched checks a candidate: the pull request run that GitHub records
 * beside it fails without starting a job.
 */
async function candidateFailedSince({ api, repository, wholeRun }) {
  for (const branch of RELEASE_CANDIDATE_BRANCHES) {
    const { workflow_runs: failed } = await api(
      `repos/${repository}/actions/workflows/${CODE_QUALITY_WORKFLOW}/runs?branch=${encodeURIComponent(branch)}&event=${CANDIDATE_CHECK_EVENT}&status=failure&per_page=${PAGE_SIZE}`,
    );
    const since = failed.some(
      (run) =>
        run.head_repository?.full_name === repository &&
        Date.parse(run.created_at) > Date.parse(wholeRun.created_at),
    );
    if (since) return true;
  }
  return false;
}

/** Whether a head that failed alone waits to hear what `main` itself is worth (ADR-1047). */
async function aHeadAwaitsMain({ api, repository }) {
  const { requests } = queueOf(await landingGitHub({ api, repository }).openPullRequests());
  return requests.some(({ awaitsMain }) => awaitsMain !== undefined);
}

/**
 * What a push to `main` with `tree` runs: `landed` with the landing's `run`, or `whole` with the
 * reason; a `forced` one runs every test file even for a change of documentation alone. `red` is
 * the status of the red marker, and `attempt` the run's own. An answer GitHub does not give means
 * that the push verifies itself.
 */
export async function readLandedPush({ api, repository, tree, red, attempt, now }) {
  // A rerun is asked for because something failed or was dropped, so it takes no one's word.
  if (attempt > 1) return whole(WHOLE_REASON.rerun);
  if (red !== "none") return whole(WHOLE_REASON.mainRed);
  try {
    const wholeRun = await recentWholeRun({ api, repository, now });
    if (wholeRun === null) return whole(WHOLE_REASON.due);
    if (await aHeadAwaitsMain({ api, repository })) return whole(WHOLE_REASON.headAwaitsMain);
    if (await candidateFailedSince({ api, repository, wholeRun }))
      return whole(WHOLE_REASON.candidateFailed);
    const run = await landingRunOf({ api, repository, tree });
    return run === null ? whole(WHOLE_REASON.notLanded) : { status: "landed", run };
  } catch (error) {
    return whole(WHOLE_REASON.unread, error.message);
  }
}
