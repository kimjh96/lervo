// Holding one pull request head on a `main` commit (ADR-0786): its finished Code quality run is
// asked to run again first, then the required check on the head is opened as in progress, naming
// that run (ADR-0802). A push to `main` and a base change no event reported both hold this way.
import {
  headSuperseded,
  newestPullRequestRun,
  runPredatesSettle,
  verificationMayHaveSettled,
} from "./ci-main-moved.mjs";
import { BudgetSpentError } from "./ci-github-rest.mjs";
import { openHold } from "./ci-main-moved-holds.mjs";
import { CODE_QUALITY_WORKFLOW, MAIN_MOVED_WORKFLOW } from "./ci-main-moved-sweep.mjs";

/** Starts the verification of a finished `run`; returns who settles the hold. */
async function verifyAgain({ api, repository, run, jobs, totalCount, log }) {
  if (run.status === "completed") {
    try {
      await api(`repos/${repository}/actions/runs/${run.id}/rerun`, { method: "POST" });
      return "rerun";
    } catch (error) {
      if (error instanceof BudgetSpentError) throw error;
      // Another rerun may have started it already; the sweep reruns it once it ends, if needed.
      log(`rerun of ${run.id} refused (${error.message}); the sweep reruns it once it ends`);
      return "sweep";
    }
  }
  // A verification job that has not started reads the hold and settles it. One that has may have
  // read the holds already, so the sweep reruns the run once it ends with the hold open.
  return verificationMayHaveSettled(run, jobs, totalCount) ? "sweep" : "pending";
}

/**
 * Holds one affected pull request head. The rerun is asked for first and the hold opened last, so
 * a budget or call that ends between them never leaves a hold nothing settles: a rerun alone still
 * verifies the head on the new `main`. The hold comes milliseconds later, while the rerun's plan or
 * the running verification job takes minutes to reach the settle step.
 */
export async function holdOne({
  api,
  repository,
  after,
  runUrl,
  pullRequest,
  summary,
  settleSince,
  log,
}) {
  const headSha = pullRequest.head;
  const { workflow_runs: runs } = await api(
    `repos/${repository}/actions/workflows/${CODE_QUALITY_WORKFLOW}/runs?event=pull_request&head_sha=${headSha}&per_page=20`,
  );
  const run = newestPullRequestRun(runs, headSha);
  if (!run) {
    log(`#${pullRequest.number}: no Code quality pull request run to verify ${headSha}; not held`);
    return "unheld";
  }
  // A push moved the pull request after it was listed. Its new head's own run started after this
  // push to `main`, so it tests the new `main`; a rerun here would cancel that run.
  if (headSuperseded(run)) {
    log(`#${pullRequest.number}: moved past ${headSha} since it was listed; not held`);
    return "superseded";
  }
  const { jobs, total_count: totalCount } = await api(
    `repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`,
  );
  if (runPredatesSettle({ run, jobs, settleSince })) {
    log(`#${pullRequest.number}: run ${run.id} predates ADR-0786 and settles nothing; not held`);
    return "predates";
  }
  const outcome = await verifyAgain({ api, repository, run, jobs, totalCount, log });
  await openHold(api, repository, {
    headSha,
    mainSha: after,
    runUrl,
    summary,
    rerunId: run.id,
  });
  log(`#${pullRequest.number}: held ${headSha}; run ${run.id}: ${outcome}`);
  return outcome;
}

/** When `code-quality-main-moved.yml` began (ADR-0786, decision 5), read once and only if needed. */
export function lazySettleSince(api, repository, log) {
  let read;
  return () =>
    (read ??= api(`repos/${repository}/actions/workflows/${MAIN_MOVED_WORKFLOW}`).then(
      ({ created_at: createdAt }) => createdAt,
      (error) => {
        if (error instanceof BudgetSpentError) throw error;
        log(`When ${MAIN_MOVED_WORKFLOW} began could not be read (${error.message})`);
        return null;
      },
    ));
}
