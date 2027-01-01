// What `main` itself was worth while a landing was tested (ADR-1047, decision 6). The red marker
// comes only after a push run of `main` failed twice, and a landing fails long before that. So a
// head that failed alone is judged by the push runs of the `main` commits it may have stood on.
import { PAGE_SIZE } from "./ci-github-rest.mjs";
import { isMainCheck } from "./ci-main-check.mjs";
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { wholeMainRuns } from "./ci-main-whole-run.mjs";
import { CODE_QUALITY_WORKFLOW } from "./ci-main-moved-head-runs.mjs";
import { CANCELLED_RUN, PASSED_RUN, RUN_ENDED, SILENCE_LIMIT_MS } from "./landing-verdict.mjs";

/**
 * What the push runs say: `passed` clears `main`; `repaired` means it was broken and passed later;
 * `undecided` waits, for a run that goes on or for the repair of a failure; `unverified` means that
 * no run says anything and none is coming.
 */
export const MAIN_STATE = {
  passed: "passed",
  repaired: "repaired",
  undecided: "undecided",
  unverified: "unverified",
};

const succeeded = ({ status, conclusion }) => status === RUN_ENDED && conclusion === PASSED_RUN;
/**
 * A newer push stops the run of an older one, which then gives no verdict (ADR-1044). Neither does a
 * pass without the whole suite: the test that failed in a landing may be broken on `main` all the
 * same (ADR-1187).
 */
const superseded = (run) =>
  run.status === RUN_ENDED &&
  (run.conclusion === CANCELLED_RUN || (succeeded(run) && run.whole === false));
const failed = (run) => run.status === RUN_ENDED && !succeeded(run) && !superseded(run);

/** The newest checks of `main`, each with whether it passed the `whole` suite. */
export async function mainRunsOf(api, repository) {
  const { workflow_runs: runs } = await api(
    `repos/${repository}/actions/workflows/${CODE_QUALITY_WORKFLOW}/runs?branch=${MAIN_BRANCH}&per_page=${PAGE_SIZE}`,
  );
  const whole = new Set((await wholeMainRuns(api, repository)).map(({ id }) => id));
  return runs.filter(isMainCheck).map((run) => ({ ...run, whole: whole.has(run.id) }));
}

/**
 * The `MAIN_STATE` of `main` between `from` and `to`, read from its push `runs`. Code quality joins
 * a head with `main` as it is when its run starts, so every commit of that time counts. When the
 * last of them was superseded, the next run with a verdict answers for it.
 */
export function mainState({ runs, from, to, now }) {
  const at = ({ created_at: created }) => Date.parse(created);
  // Two pushes can share a second, and the list is newest first.
  const ordered = runs.toSorted((left, right) => at(left) - at(right) || left.id - right.id);
  const first = ordered.findLastIndex((run) => at(run) <= Date.parse(from));
  // The list does not reach back to the commit the landing was built on.
  if (first === -1) return MAIN_STATE.unverified;
  const last = ordered.findLastIndex((run) => at(run) <= Date.parse(to));
  const verdict = ordered.findIndex((run, index) => index >= last && !superseded(run));
  const judged = ordered
    .slice(first, verdict === -1 ? undefined : verdict + 1)
    .filter((run) => !superseded(run));
  const broken = judged.findLast(failed);
  if (broken) {
    const later = ordered.slice(ordered.indexOf(broken) + 1);
    return later.some((run) => succeeded(run) && !superseded(run))
      ? MAIN_STATE.repaired
      : MAIN_STATE.undecided;
  }
  if (judged.some((run) => !succeeded(run))) return MAIN_STATE.undecided;
  if (verdict !== -1) return MAIN_STATE.passed;
  const quietSince = Math.max(...ordered.map(({ updated_at: updated }) => Date.parse(updated)));
  return now - quietSince < SILENCE_LIMIT_MS ? MAIN_STATE.undecided : MAIN_STATE.unverified;
}
