// Holding one pull request head on a `main` commit (ADR-0786): the required check on the head is
// opened as in progress, naming the head's Code quality run (ADR-0802). It asks for no rerun; the
// sweep that follows every hold starts them, a few at a time (ADR-0971). A push to `main` and a base
// change no event reported both hold this way.
import {
  headSuperseded,
  newestPullRequestRun,
  runPredatesSettle,
  verificationMayHaveSettled,
} from "./ci-main-moved.mjs";
import { BudgetSpentError, retryTransient } from "./ci-github-rest.mjs";
import { CODE_QUALITY_WORKFLOW, headRuns } from "./ci-main-moved-head-runs.mjs";
import { closeGate } from "./ci-main-moved-gate.mjs";
import { openHold } from "./ci-main-moved-holds.mjs";
import { MAIN_MOVED_WORKFLOW } from "./ci-main-moved-sweep.mjs";

/**
 * Who settles a hold opened now. A verification job that has not started reads the hold and settles
 * it (`pending`). One that has may have read the holds already, and an ended run reads nothing, so
 * the sweep reruns the run once it has ended with the hold open.
 */
function settledBy(run, jobs, totalCount) {
  if (run.status === "completed") return "sweep";
  return verificationMayHaveSettled(run, jobs, totalCount) ? "sweep" : "pending";
}

/**
 * Holds one affected pull request head. The hold names the run that verifies the head again, so a
 * budget or call that ends right after it leaves a hold the next sweep finds and settles. The status
 * that keeps the hold in force follows it (ADR-1000).
 *
 * The reads and both writes are tried again after a transient failure.
 */
export async function holdOne({
  api,
  repository,
  after,
  runUrl,
  pullRequest,
  summary,
  settleSince,
  sleep,
  log,
}) {
  const retrying = retryTransient(api, { sleep });
  const headSha = pullRequest.head;
  const run = newestPullRequestRun(
    await headRuns(retrying, repository, CODE_QUALITY_WORKFLOW, headSha),
    headSha,
  );
  if (!run) {
    log(`#${pullRequest.number}: no Code quality pull request run to verify ${headSha}; not held`);
    return "unheld";
  }
  // A push moved the pull request after it was listed. Its new head's own run started after this
  // push to `main`, so it tests the new `main`.
  if (headSuperseded(run)) {
    log(`#${pullRequest.number}: moved past ${headSha} since it was listed; not held`);
    return "superseded";
  }
  const { jobs, total_count: totalCount } = await retrying(
    `repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`,
  );
  if (runPredatesSettle({ run, jobs, settleSince })) {
    log(`#${pullRequest.number}: run ${run.id} predates ADR-0786 and settles nothing; not held`);
    return "predates";
  }
  const outcome = settledBy(run, jobs, totalCount);
  await openHold(retrying, repository, {
    headSha,
    mainSha: after,
    runUrl,
    summary,
    rerunId: run.id,
  });
  await closeGate(retrying, repository, headSha, runUrl);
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
