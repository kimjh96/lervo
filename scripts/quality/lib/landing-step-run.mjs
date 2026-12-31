// One run of the landing step (ADR-1193): what follows the newest merge and check of `main`, then every
// step of the queue that is possible now. All state is on GitHub and each part does only what is
// missing, so a run that was cut off anywhere is continued by the next one.
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { changedPaths } from "./landing-git-diff.mjs";
import { takeOwnSteps } from "./landing-own-steps.mjs";
import { RUN_ENDED } from "./landing-verdict.mjs";
import { startMainFollowUps } from "./main-follow-ups.mjs";

/** A check starts this step once its verdict is there; jobs that judge nothing end up to minutes later. */
const ENDING_PAUSE_MS = 10_000;
const ENDING_READS_LIMIT = 30;
const defaultSleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Waits until GitHub calls the run `runId` ended; what follows a check reads its conclusion. */
async function waitForEnd({ api, repository, runId, log, sleep }) {
  for (let reads = 1; ; reads += 1) {
    const { status } = await api(`repos/${repository}/actions/runs/${runId}`);
    if (status === RUN_ENDED) return;
    if (reads >= ENDING_READS_LIMIT) {
      log(`landing_check_goes_on: run ${runId} has not ended. The next step follows its end.`);
      return;
    }
    await sleep(ENDING_PAUSE_MS);
  }
}

/**
 * Runs the step. `runId` is the check whose last job started it, or empty. A landing GitHub does not
 * merge although its checks allow it fails the run, because nothing else would tell of it.
 */
export async function runLandingStep({
  api,
  repository,
  git,
  github,
  runId,
  workflowText,
  template,
  readMainRed,
  log,
  sleep = defaultSleep,
}) {
  if (runId) await waitForEnd({ api, repository, runId, log, sleep });
  const followUps = () =>
    startMainFollowUps({
      api,
      repository,
      changedPaths: (before, after) => changedPaths({ git, before, after }),
      workflowText,
      log,
      sleep,
    });
  await followUps();
  const steps = await takeOwnSteps({
    github,
    afterMerge: followUps,
    readMainRed,
    template,
    log,
    sleep,
  });
  if (steps.at(-1) === "merge_refused")
    throw new Error(
      `landing_merge_refused: GitHub did not merge the landing into ${MAIN_BRANCH}, though its checks allow it. The next step tries again; read the reason on its pull request.`,
    );
  return steps;
}
