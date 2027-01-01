// The steps the landing queue takes by itself (ADR-1183, decision 8), without an agent's command to
// drive it. A run takes every step that is possible now and ends; whatever makes another one possible
// starts the next run. All state is on GitHub and is read again before each step, so a run that was
// cut off is continued by the next one.
import { stepLine } from "./landing-notices.mjs";
import { queueOf } from "./landing-queue.mjs";
import { CHECK_ENDING, landingStep, PROOFS_STOPPED } from "./landing-step.mjs";

/** The steps after which the queue may have another one to take at once. */
const LEADS_ON = new Set([
  "members_changed",
  "conflicts_with_main",
  "main_moved",
  PROOFS_STOPPED,
  "merged",
  "split",
]);
/** GitHub computes a landing's merge state in seconds, and no event tells when it is there. */
const NOT_COMPUTED = "UNKNOWN";
const COMPUTING_PAUSE_MS = 5_000;
const COMPUTING_READS_LIMIT = 12;
/**
 * The jobs of a check that judge nothing end up to minutes after its verdict. Mostly the check itself
 * starts the step and is waited for first; a start that names no check waits here.
 */
const ENDING_PAUSE_MS = 20_000;
const ENDING_READS_LIMIT = 15;
/** More steps than one run needs: it closes, splits, or merges the one landing and opens the next. */
const STEPS_LIMIT = 20;
const defaultSleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The queue as it is now, once GitHub knows whether its first landing merges, if it soon does. */
async function readQueue({ github, sleep }) {
  for (let reads = 1; ; reads += 1) {
    const queue = queueOf(await github.openPullRequests());
    const computing = queue.landings[0]?.mergeState === NOT_COMPUTED;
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
  let endings = 0;
  while (steps.length < STEPS_LIMIT) {
    const queue = await readQueue({ github, sleep });
    const taken = await landingStep({ github, queue, log, ...rest });
    if (taken.step === CHECK_ENDING && (endings += 1) <= ENDING_READS_LIMIT) {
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
