// Ends a run whose verdict can no longer admit its head (ADR-0997). A run tests the head on the
// `main` its plan read. Once a newer `main` holds the head, the run's pass cannot admit the merge,
// yet it kept its runners to the end and its rerun waited for that: on 2026-12-26, 50 passes had
// gone stale a median of 35 minutes before their run ended. The sweep cancels such a run, and the
// run's own settle step then opens the hold again and asks for the next sweep.
import { BudgetSpentError, GitHubCallError } from "./ci-github-rest.mjs";
import { CODE_QUALITY_WORKFLOW } from "./ci-main-moved-head-runs.mjs";
import { nameGivenWay } from "./ci-main-moved-holds.mjs";
import { attemptName } from "./ci-main-moved.mjs";

const PLAN_JOB = "Plan verification";
// A failed job is a verdict its author still needs, and a cancelled one means the run already ends.
const ENDING_CONCLUSIONS = ["failure", "timed_out", "cancelled"];

/**
 * Whether the plan among `jobs` read `main` before the commit `hold` is for landed at `landedAt`.
 * A plan that ended before then cannot have read it. A plan still running, or an unreadable time,
 * proves nothing. A commit dated after its own hold has a wrong clock, so it proves nothing either.
 */
function plannedBefore({ jobs, hold, landedAt }) {
  const plan = jobs.find(({ name }) => name === PLAN_JOB);
  const planned = plan?.conclusion === "success" ? Date.parse(plan.completed_at) : NaN;
  const landed = Date.parse(landedAt ?? "");
  return planned < landed && landed <= Date.parse(hold.started_at);
}

/**
 * Whether `run` should give way to `hold`, the newest open hold of its head. Only a head that
 * `passed` before gives way, so every head's first run ends and its author learns the result.
 */
export async function givesWay({ api, repository, run, jobs, hold, passed }) {
  if (!passed || !String(run.path ?? "").endsWith(`/${CODE_QUALITY_WORKFLOW}`)) return false;
  // A hold is listed among the jobs too, without labels; its conclusion is no job's.
  const ending = ({ labels, conclusion }) =>
    (labels ?? []).length > 0 && ENDING_CONCLUSIONS.includes(conclusion);
  if (jobs.some(ending)) return false;
  const { commit } = await api(`repos/${repository}/commits/${hold.external_id}`);
  return plannedBefore({ jobs, hold, landedAt: commit?.committer?.date });
}

/**
 * Cancels `run` for `hold`. The hold names the attempt first, so the settle step can tell this
 * cancel from a person's. Returns the head's outcome.
 */
export async function giveWay({ api, repository, headSha, run, hold, log }) {
  const attempt = attemptName(run.id, run.run_attempt ?? 1);
  await nameGivenWay(api, repository, hold, attempt);
  try {
    await api(`repos/${repository}/actions/runs/${run.id}/cancel`, { method: "POST" });
  } catch (error) {
    if (error instanceof BudgetSpentError) throw error;
    // GitHub refuses to cancel a run that has just ended; its own settle step has the hold.
    if (!(error instanceof GitHubCallError) || error.status !== 409) throw error;
    log(`${headSha}: run attempt ${attempt} ended before it could give way`);
    return "running";
  }
  log(
    `${headSha}: cancelled run attempt ${attempt}, which tested a main older than ${hold.external_id}`,
  );
  return "gave_way";
}
