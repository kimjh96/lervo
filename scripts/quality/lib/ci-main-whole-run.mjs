// The runs that ran the whole suite on `main` (ADR-1187). A push that took a landing's
// pass is green too, so its conclusion alone does not say that every test ran there.
import { PAGE_SIZE } from "./ci-github-rest.mjs";
import { MAIN_BRANCH } from "./ci-main-moved.mjs";

/** The artifact a run on `main` leaves once it ran and passed every test file itself. */
export const WHOLE_MAIN_ARTIFACT = "lervo-ci-main-whole";
/** How old the newest whole run may be before the next push to `main` runs the whole suite. */
export const WHOLE_MAIN_INTERVAL_MS = 6 * 3_600_000;

/** The runs of `main` that left `WHOLE_MAIN_ARTIFACT`, as GitHub names them there, newest first. */
export async function wholeMainRuns(api, repository) {
  const { artifacts } = await api(
    `repos/${repository}/actions/artifacts?name=${WHOLE_MAIN_ARTIFACT}&per_page=${PAGE_SIZE}`,
  );
  return artifacts
    .filter(({ name, workflow_run: run }) => name === WHOLE_MAIN_ARTIFACT && ownMainRun(run))
    .map(({ workflow_run: run }) => run)
    .toSorted((left, right) => right.id - left.id);
}

/** A fork's branch can be called `main` as well. */
const ownMainRun = (run) =>
  run?.head_branch === MAIN_BRANCH && run.head_repository_id === run.repository_id;
