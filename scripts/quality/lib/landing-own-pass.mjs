// Whether a pull request's own run already verified all that a landing of it alone would (ADR-1214).
import { classifyCiChanges } from "./ci-change-classification.mjs";
import { allPages } from "./ci-github-rest.mjs";
import { passedBase } from "./ci-passed-base.mjs";
import { PASSED_RUN, RUN_ENDED } from "./landing-verdict.mjs";

/** GitHub lists no more files of a pull request than this, and does not say that it cut the list. */
const FILES_LISTED_LIMIT = 3_000;
const FULL_COVERAGE = "full";

/**
 * Whether `run`, the newest Code quality run of pull request `number`, passed on the commit `main`,
 * and a landing would ask for nothing more. A landing of code also runs the tests of what depends on
 * the change and the distribution checks (ADR-1159, ADR-1162), so only documentation qualifies.
 */
export async function passedAsLanding({ api, repository, number, run, main }) {
  if (run?.status !== RUN_ENDED || run.conclusion !== PASSED_RUN) return false;
  const attempt = `repos/${repository}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`;
  if (passedBase(await allPages(api, attempt, ({ jobs }) => jobs)) !== main) return false;
  const files = await allPages(api, `repos/${repository}/pulls/${number}/files`, (page) => page);
  if (files.length >= FILES_LISTED_LIMIT) return false;
  const paths = files.flatMap(({ filename, previous_filename: before }) =>
    before ? [filename, before] : [filename],
  );
  return classifyCiChanges(paths).coverage !== FULL_COVERAGE;
}
