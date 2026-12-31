// Starts a workflow run with a dispatch and does not end before GitHub lists it (ADR-1192). A run
// appears in GitHub's list some seconds later, and whoever reads that list next would start it twice.
import { GitHubCallError } from "./ci-github-rest.mjs";

const LISTING_PAUSE_MS = 3_000;
const LISTING_READS_LIMIT = 20;
const defaultSleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** GitHub took the start and shows no run of it. The next step reads the list again. */
const unlisted = (workflow, ref) =>
  new GitHubCallError(
    `dispatched_run_unlisted: GitHub took the start of ${workflow} on ${ref} but does not list its run. The next step looks again and starts it if it is missing.`,
    200,
  );

/** Dispatches `workflow` on `ref` with `inputs`, and waits until `listed()` finds the new run. */
export async function startListedRun({
  api,
  repository,
  workflow,
  ref,
  inputs,
  listed,
  sleep = defaultSleep,
}) {
  await api(`repos/${repository}/actions/workflows/${workflow}/dispatches`, {
    method: "POST",
    body: { ref, inputs },
  });
  for (let reads = 1; !(await listed()); reads += 1) {
    if (reads >= LISTING_READS_LIMIT) throw unlisted(workflow, ref);
    await sleep(LISTING_PAUSE_MS);
  }
}
