// The `main` commit an earlier attempt of this run passed on, as its verification job recorded it
// in a step name (ADR-1035). GitHub keeps the steps of every attempt, so no artifact is needed.
import { isRevision, verificationJob } from "./ci-main-moved.mjs";

/** What the verification job's step is named before the tested base; the workflow writes the same. */
export const PASSED_BASE_STEP = "Passed on base: ";
/** How many earlier attempts are read, newest first; an older pass is not looked for. */
export const EARLIER_ATTEMPT_LIMIT = 10;
/** GitHub's largest page. A run lists about 20 jobs, holds included. */
const JOBS_PAGE = 100;

/** The base an attempt's `jobs` record a pass on, or null when its verification did not pass. */
export function passedBase(jobs) {
  const job = verificationJob(jobs);
  if (job?.conclusion !== "success") return null;
  const step = (job.steps ?? []).find(
    ({ name, conclusion }) => conclusion === "success" && name.startsWith(PASSED_BASE_STEP),
  );
  const base = step?.name.slice(PASSED_BASE_STEP.length);
  return isRevision(base) ? base : null;
}

/**
 * The base of the newest attempt before `attempt` of run `runId` that passed: `read` with its
 * `base`, `none` when no read attempt recorded a pass, or `unread` when an attempt could not be
 * read. `api` is `githubApi`, retried by the caller.
 */
export async function readPassedBase({ api, repository, runId, attempt }) {
  const oldest = Math.max(1, attempt - EARLIER_ATTEMPT_LIMIT);
  for (let earlier = attempt - 1; earlier >= oldest; earlier -= 1) {
    let page;
    try {
      page = await api(
        `repos/${repository}/actions/runs/${runId}/attempts/${earlier}/jobs?per_page=${JOBS_PAGE}`,
      );
    } catch (error) {
      return { status: "unread", detail: error.message };
    }
    if (!Array.isArray(page?.jobs))
      return { status: "unread", detail: `the answer for attempt ${earlier} holds no job list` };
    const base = passedBase(page.jobs);
    if (base) return { status: "read", base };
    if (page.total_count > page.jobs.length)
      return { status: "unread", detail: `attempt ${earlier} lists more jobs than one page` };
  }
  return { status: "none" };
}
