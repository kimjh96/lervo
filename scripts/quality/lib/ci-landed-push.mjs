// Whether a push to `main` may take the pass of the landing that made it (ADR-1187).
// The landing verified exactly this tree minutes before, so the push runs nothing again. What its
// selection cannot see is left to the whole suite, which runs on the first push after six hours.
import { WHOLE_MAIN_INTERVAL_MS, wholeMainRuns } from "./ci-main-whole-run.mjs";
import { CODE_QUALITY_PATH, isVerifiedOwnRun } from "./ci-reuse-receipts.mjs";
import { landingGitHub } from "./landing-github.mjs";
import { isLandingBranch, queueOf } from "./landing-queue.mjs";

/** The step of the required check that a landed push alone runs; the main guard reads its name. */
export const LANDED_PASS_STEP = "Passed by the landing of this tree";
/** The receipt a passed landing leaves for the tree it verified. */
export const landingReceipt = (tree) => `lervo-ci-landing-${tree}`;

/** Why a push runs the suite: the first two run all of it, whatever the push changed. */
export const WHOLE_REASON = {
  due: "whole_run_due",
  headAwaitsMain: "head_awaits_main",
  rerun: "rerun",
  mainRed: "main_red",
  notLanded: "tree_not_landed",
  unread: "landing_unread",
};
const FORCED = new Set([WHOLE_REASON.due, WHOLE_REASON.headAwaitsMain]);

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

/** Whether the newest whole run of `main` passed and is younger than the interval. */
async function wholeRunIsRecent({ api, repository, now }) {
  const [newest] = await wholeMainRuns(api, repository);
  if (!newest) return false;
  const run = await api(`repos/${repository}/actions/runs/${newest.id}`);
  const recent = now - Date.parse(run.created_at) < WHOLE_MAIN_INTERVAL_MS;
  return recent && run.path === CODE_QUALITY_PATH && run.conclusion === "success";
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
    if (!(await wholeRunIsRecent({ api, repository, now }))) return whole(WHOLE_REASON.due);
    if (await aHeadAwaitsMain({ api, repository })) return whole(WHOLE_REASON.headAwaitsMain);
    const run = await landingRunOf({ api, repository, tree });
    return run === null ? whole(WHOLE_REASON.notLanded) : { status: "landed", run };
  } catch (error) {
    return whole(WHOLE_REASON.unread, error.message);
  }
}
