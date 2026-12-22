// The sweep of `ci-main-moved.mjs` (ADR-0802): reruns a pull request run that ended while a hold of
// its head was still open. A hold names the run that settles it, so nothing waits for that run to
// end; the sweep looks for ended ones on a schedule, on a dispatch from a verification job that
// left a hold open, and after every push's holds.
import {
  holdRequest,
  isRevision,
  newestOpenHold,
  newestPullRequestRun,
  sweepDecision,
  verificationMayHaveSettled,
} from "./ci-main-moved.mjs";
import { BudgetSpentError, GitHubCallError, allPages } from "./ci-github-rest.mjs";
import {
  CODE_QUALITY_WORKFLOW,
  VERIFYING_WORKFLOWS,
  activeRunBeside,
  headRuns,
} from "./ci-main-moved-head-runs.mjs";
import { holdsOf, refuseHolds } from "./ci-main-moved-holds.mjs";

export const MAIN_MOVED_WORKFLOW = "code-quality-main-moved.yml";
// A run whose verification job has started ends within its last job, about 2.5 minutes on
// 2026-12-08. The sweep looks at such a run again for up to 2 minutes instead of leaving it to the
// next sweep; no other run is waited for.
const SWEEP_GRACE_ROUNDS = 6;
const SWEEP_GRACE_MS = 20_000;

const defaultSleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The run a hold names, or null when it is gone or is not a Code quality pull request run. */
async function namedRun(api, repository, headSha, request) {
  if (request.legacy) {
    // A hold opened before holds named their run: the run `hold` would have chosen.
    return newestPullRequestRun(
      await headRuns(api, repository, CODE_QUALITY_WORKFLOW, headSha),
      headSha,
    );
  }
  if (!request.runId) return null;
  let run;
  try {
    run = await api(`repos/${repository}/actions/runs/${request.runId}`);
  } catch (error) {
    if (error instanceof GitHubCallError && error.status === 404) return null;
    throw error;
  }
  // A base-change run calls Code quality, whose settle step then names the caller's run.
  const workflow = String(run.path ?? "")
    .split("/")
    .pop();
  return VERIFYING_WORKFLOWS.includes(workflow) && run.event === "pull_request" ? run : null;
}

/** One head of the sweep; `finishing` marks a running run whose verification job has started. */
async function sweepOne({ api, repository, headSha, log }) {
  const holds = await holdsOf(api, repository, headSha);
  const newest = newestOpenHold(holds);
  const run = newest ? await namedRun(api, repository, headSha, holdRequest(newest)) : null;
  const decision = sweepDecision({ holds, run, headSha });
  if (decision === "running") {
    const { jobs, total_count: totalCount } = await api(
      `repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`,
    );
    return { decision, finishing: verificationMayHaveSettled(run, jobs, totalCount) };
  }
  if (decision === "stays")
    log(
      `::warning::${headSha}: a hold stays open that no rerun settles; push or run Code quality again`,
    );
  if (decision === "no_run")
    log(`::warning::${headSha}: no Code quality run to rerun for its open hold`);
  if (decision !== "rerun") return { decision };
  // The other verifying run settles the holds or opens them again; a rerun here would cancel it.
  const active = await activeRunBeside(api, repository, headSha, run.id);
  if (active) {
    log(`${headSha}: run ${run.id} ended with a hold open, but run ${active.id} verifies the head`);
    return { decision: "running", finishing: false };
  }
  try {
    await api(`repos/${repository}/actions/runs/${run.id}/rerun`, { method: "POST" });
    log(`${headSha}: run ${run.id} ended with a hold open; reran it`);
    return { decision };
  } catch (error) {
    if (error instanceof BudgetSpentError) throw error;
    // A rerun someone else started is refused too; that run settles the holds when it ends.
    const again = await api(`repos/${repository}/actions/runs/${run.id}`);
    if (again.status !== "completed") return { decision: "running", finishing: false };
    await refuseHolds(api, repository, holds, error.message);
    log(`::warning::Run ${run.id} cannot run again (${error.message}); its holds failed`);
    return { decision: "refused" };
  }
}

/**
 * Reruns, for every open pull request head, the run its newest open hold names once that run ended
 * with the hold open. `pullRequests` is the open list `hold` already read; otherwise it is read
 * here. A head whose calls fail is reported as `error` and the others go on. A run in its last job
 * is looked at again a few times, so a hold opened as that job read the holds needs no other sweep.
 */
export async function sweep({
  api,
  repository,
  pullRequests,
  sleep = defaultSleep,
  log = console.log,
}) {
  const heads = (
    pullRequests ??
    (await allPages(api, `repos/${repository}/pulls?state=open&base=main`)).map((pullRequest) => ({
      number: pullRequest.number,
      head: pullRequest.head?.sha,
    }))
  ).filter((pullRequest) => isRevision(pullRequest.head));
  const outcomes = new Map();
  let pending = heads;
  for (let round = 0; pending.length > 0; round += 1) {
    if (round > 0) await sleep(SWEEP_GRACE_MS);
    const finishing = [];
    for (const pullRequest of pending) {
      let result;
      try {
        result = await sweepOne({ api, repository, headSha: pullRequest.head, log });
      } catch (error) {
        if (error instanceof BudgetSpentError) throw error;
        log(`::warning::#${pullRequest.number}: not swept (${error.message})`);
        result = { decision: "error" };
      }
      outcomes.set(pullRequest.number, { number: pullRequest.number, outcome: result.decision });
      if (result.finishing) finishing.push(pullRequest);
    }
    pending = round < SWEEP_GRACE_ROUNDS ? finishing : [];
  }
  const swept = [...outcomes.values()];
  const acted = swept.filter(({ outcome }) => outcome !== "settled");
  log(
    `Swept ${swept.length} open heads: ${acted.map(({ number, outcome }) => `#${number} ${outcome}`).join(", ") || "no open hold"}`,
  );
  return swept;
}
