// The steps the landing queue takes by itself (ADR-1183, decision 8), without an agent's command to
// drive it. A run takes every step that is possible now and ends; whatever makes another one possible
// starts the next run. All state is on GitHub and is read again before each step, so a run that was
// cut off is continued by the next one.
import { ADMITTING, OPENED_AFTER_REFUSAL } from "./landing-lone.mjs";
import { NOT_COMPUTED } from "./landing-merge-state.mjs";
import { stepLine } from "./landing-notices.mjs";
import { queueOf } from "./landing-queue.mjs";
import { isRelease } from "./landing-release.mjs";
import { landingStep } from "./landing-step.mjs";
import { PROOFS_STOPPED } from "./landing-stopped-proofs.mjs";
import { CHECK_ENDING } from "./landing-verdict.mjs";

/** The steps after which the queue may have another one to take at once. */
const LEADS_ON = new Set([
  "members_changed",
  "conflicts_with_main",
  "main_moved",
  PROOFS_STOPPED,
  OPENED_AFTER_REFUSAL,
  "merged",
  "split",
]);
const COMPUTING_PAUSE_MS = 5_000;
const COMPUTING_READS_LIMIT = 12;
/** The steps that wait for something GitHub does within minutes, and that no event tells. */
const SOON_OVER = new Set([CHECK_ENDING, ADMITTING]);
/**
 * The jobs of a check that judge nothing end up to minutes after its verdict. Mostly the check itself
 * starts the step and is waited for first; a start that names no check waits here.
 */
const ENDING_PAUSE_MS = 20_000;
const ENDING_READS_LIMIT = 15;
/** GitHub refuses a merge for some seconds while it takes in the one before. */
const REFUSED_PAUSE_MS = 20_000;
/** More steps than one run needs: it closes, splits, or merges the one landing and opens the next. */
const STEPS_LIMIT = 20;
const defaultSleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The queue as it is now, once GitHub knows whether what merges next can, if it soon does. */
async function readQueue({ github, sleep }) {
  for (let reads = 1; ; reads += 1) {
    const queue = queueOf(await github.openPullRequests(), await github.loneBranches());
    const next = queue.landings[0] ?? queue.requests.find(isRelease);
    const computing = next?.mergeState === NOT_COMPUTED;
    if (!computing || reads >= COMPUTING_READS_LIMIT) return queue;
    await sleep(COMPUTING_PAUSE_MS);
  }
}

/**
 * Takes the steps that are possible now. Returns their names, the last of which has to wait.
 * `afterMerge(commit)` starts what follows a merge, before the next landing takes the runners.
 */
export async function takeOwnSteps({ github, afterMerge, log, sleep = defaultSleep, ...rest }) {
  const steps = [];
  const pause = () => sleep(REFUSED_PAUSE_MS);
  let endings = 0;
  while (steps.length < STEPS_LIMIT) {
    const queue = await readQueue({ github, sleep });
    const taken = await landingStep({ github, queue, log, pause, ...rest });
    if (SOON_OVER.has(taken.step) && (endings += 1) <= ENDING_READS_LIMIT) {
      await sleep(ENDING_PAUSE_MS);
      continue;
    }
    log(stepLine(taken));
    steps.push(taken.step);
    if (taken.step === "merged") await afterMerge(taken.commit);
    if (!LEADS_ON.has(taken.step)) return steps;
  }
  throw new Error(`landing_steps_unending: ${steps.join(", ")}`);
}
