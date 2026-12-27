// Ends the runs a newer run of the same pull request or dispatched branch replaces (ADR-1033). A
// concurrency group did that until then, but GitHub holds a new run back until every job of the
// cancelled one has ended, its report jobs too, and those can wait for a runner.
import { PAGE_SIZE, retryTransient } from "./ci-github-rest.mjs";
import { VERIFYING_WORKFLOWS } from "./ci-main-moved-head-runs.mjs";

/** GitHub refuses to cancel a run that ended meanwhile with this status. */
const ALREADY_ENDED = 409;
/** The plan step that calls this has two minutes, and every call may take 30 seconds. */
const ATTEMPTS = 2;

/**
 * The unfinished `runs` that `current` replaces. A rerun keeps its run's identifier, so a run only
 * replaces runs created before it, never a newer one. GitHub lists the open pull request a run
 * verifies, and none for a fork's or a merged one's, which are left to end by themselves.
 */
export function olderRuns(runs, current) {
  return runs.filter(
    (run) =>
      run.status !== "completed" &&
      run.id < current.id &&
      run.event === current.event &&
      run.head_branch === current.branch &&
      (current.event !== "pull_request" ||
        (run.pull_requests?.length === 1 && run.pull_requests[0].number === current.pullRequest)),
  );
}

/**
 * Cancels every run `current` replaces, in Code quality and in its base-change run. Returns the
 * identifiers it `cancelled` and the messages of the calls that `failed`; it never throws for a
 * refused call, since a run left alone only spends runners.
 */
export async function cancelOlderRuns({ api: givenApi, repository, current, sleep }) {
  const api = retryTransient(givenApi, { attempts: ATTEMPTS, sleep });
  const query = `branch=${encodeURIComponent(current.branch)}&event=${current.event}&per_page=${PAGE_SIZE}`;
  const cancelled = [];
  const failed = [];
  const attempt = async (call) => {
    try {
      await call();
    } catch (error) {
      failed.push(error.message);
    }
  };
  await Promise.all(
    VERIFYING_WORKFLOWS.map((workflow) =>
      attempt(async () => {
        const { workflow_runs: runs } = await api(
          `repos/${repository}/actions/workflows/${workflow}/runs?${query}`,
        );
        await Promise.all(
          olderRuns(runs, current).map(({ id }) =>
            attempt(async () => {
              try {
                await api(`repos/${repository}/actions/runs/${id}/cancel`, { method: "POST" });
                cancelled.push(id);
              } catch (error) {
                if (error.status !== ALREADY_ENDED) throw error;
              }
            }),
          ),
        );
      }),
    ),
  );
  return { cancelled, failed };
}
