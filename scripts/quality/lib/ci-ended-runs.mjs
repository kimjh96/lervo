// The Code quality runs that ended in a stretch of time, which the time watch reads (ADR-1224).
import { PAGE_SIZE, allPages } from "./ci-github-rest.mjs";
import { CODE_QUALITY_WORKFLOW } from "./ci-main-moved-head-runs.mjs";

const DAY_MS = 86_400_000;
/** About 260 runs end a day; GitHub lists no more than 1,000 of one range. */
const MAXIMUM_PAGES = 10;

/** Every ended Code quality run of this repository's own branches since `since`, newest first. */
export async function listEndedRuns({ repository, since, now, request }) {
  const runs = new Map();
  const text = (time) => new Date(time).toISOString();
  for (let day = since; day < now; day += DAY_MS) {
    const range = `${text(day)}..${text(Math.min(day + DAY_MS, now))}`;
    const listed = await allPages(
      request,
      `repos/${repository}/actions/workflows/${CODE_QUALITY_WORKFLOW}/runs?status=completed&created=${range}`,
      ({ workflow_runs: batch }) => batch,
      { pageLimit: MAXIMUM_PAGES },
    );
    // The list stops there without a word, and the runs left out could be the slow ones.
    if (listed.length === MAXIMUM_PAGES * PAGE_SIZE) throw new Error("ci_ended_runs_too_many");
    for (const run of listed)
      if (run.head_repository?.full_name === repository) runs.set(run.id, run);
  }
  return [...runs.values()].toSorted((left, right) => right.id - left.id);
}
