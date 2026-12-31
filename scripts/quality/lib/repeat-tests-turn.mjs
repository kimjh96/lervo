// When a request to repeat tests may take a runner. GitHub gives queued jobs no priority, and a macOS
// job gets its runner before the Linux jobs that wait, so the request itself holds back (ADR-1142).
import { allPages, readCoreBudget } from "./ci-github-rest.mjs";
import {
  LOGIN_CALLS_KEPT,
  OTHER_RUNNER_KINDS,
  RECENT_REQUESTS,
  RECENT_RUNS_READ,
  REPEAT_WORKFLOW,
} from "./repeat-tests-contract.mjs";
import { checksWaitText, loginBudgetText, othersRunText } from "./repeat-tests-text.mjs";

/**
 * A repetition starts while at most this many checks wait. Replayed over a full day (2026-12-28),
 * 100 repetitions of 10 minutes made a passed Code quality run 6 minutes longer at the median with
 * 10, 11 with no limit, and with 0 a repetition waited 12 hours.
 */
export const MAXIMUM_WAITING_CHECKS = 10;

const UNFINISHED = ["queued", "in_progress"];
const onLinux = ({ labels }) =>
  !labels.some((label) => OTHER_RUNNER_KINDS.some((kind) => label.includes(kind)));

/** The runs of this workflow, newest first. A run's title says how long its request waited. */
export async function repeatRuns({ api, repository }) {
  const path = `repos/${repository}/actions/workflows/${REPEAT_WORKFLOW}/runs?per_page=${RECENT_RUNS_READ}`;
  return (await api(path)).workflow_runs;
}

/** How many Linux jobs wait for a runner; it stops reading once more than `enough` do. */
export async function waitingChecks({ api, repository, enough = MAXIMUM_WAITING_CHECKS }) {
  let waiting = 0;
  for (const status of UNFINISHED) {
    const runs = await allPages(
      api,
      `repos/${repository}/actions/runs?status=${status}`,
      (page) => page.workflow_runs,
    );
    for (const { id } of runs) {
      const jobs = await allPages(
        api,
        `repos/${repository}/actions/runs/${id}/jobs?filter=latest`,
        (page) => page.jobs,
      );
      waiting += jobs.filter((job) => job.status === "queued" && onLinux(job)).length;
      if (waiting > enough) return waiting;
    }
  }
  return waiting;
}

const WAITED = /, waited (\d+) min$/u;
export const runTitle = (request, waitedMs, kind = "Repeat tests") =>
  `${kind} ${request}, waited ${Math.round(waitedMs / 60_000)} min`;
/** Minutes the newest requests waited before they started, from the titles of their runs. */
export const recentWaits = (runs, count = RECENT_REQUESTS) =>
  runs
    .map(({ display_title: title }) => WAITED.exec(title ?? ""))
    .filter((match) => match !== null)
    .slice(0, count)
    .map(([, minutes]) => Number(minutes));

/**
 * Whether a request may start: `ready`, or the `reason` it waits for. The calls the login has left
 * are read first, which costs none, and then the other requests, which takes one. A budget that
 * cannot be read holds nothing back.
 */
export async function readTurn({ api, repository }) {
  const budget = await readCoreBudget(api);
  if (budget !== null && budget.remaining < LOGIN_CALLS_KEPT)
    return {
      ready: false,
      recent: [],
      reason: loginBudgetText(budget.remaining, new Date(budget.reset * 1000)),
    };
  const runs = await repeatRuns({ api, repository });
  const recent = recentWaits(runs);
  const others = runs.filter(({ status }) => status !== "completed").length;
  if (others > 0) return { ready: false, recent, reason: othersRunText(others) };
  const waiting = await waitingChecks({ api, repository });
  if (waiting <= MAXIMUM_WAITING_CHECKS) return { ready: true, recent };
  return {
    ready: false,
    recent,
    reason: checksWaitText(MAXIMUM_WAITING_CHECKS),
  };
}
