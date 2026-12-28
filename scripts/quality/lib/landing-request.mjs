// A requester's side of the landing queue (ADR-1047): asks for one head, then takes the queue's steps
// until that head is on `main` or has left the queue.
import { GitHubCallError } from "./ci-github-rest.mjs";
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import {
  failedStepLine,
  landingOutcome,
  leftQueueDescription,
  stepLine,
} from "./landing-notices.mjs";
import { isReviewRecord, parseRequest, queueOf, requestDescription } from "./landing-queue.mjs";
import { landingStep } from "./landing-step.mjs";

// A landing takes about as long as one Code quality run, so a step every two minutes is enough. All
// requesters drive the same queue with one login's hourly calls, so each waits that long for every
// head that waits, up to PACE_LIMIT, and together they still take about one step in two minutes.
const STEP_MS = 120_000;
/** The most steps' time a driver waits, so that a queue whose other drivers ended still moves. */
const PACE_LIMIT = 5;
const pauseFor = (waiting) => STEP_MS * Math.min(Math.max(waiting, 1), PACE_LIMIT);
/** How many steps in a row may fail before the driver gives up; the request stays in the queue. */
const FAILED_STEPS_LIMIT = 15;
/** How many steps in a row GitHub may refuse a merge the checks allow before the driver says so. */
const REFUSED_MERGES_LIMIT = 15;
const defaultSleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Why `head` cannot be asked for, or null. */
async function refusalOf({ github, number, head, review }) {
  if (!isReviewRecord(review)) return landingOutcome("reviewMissing");
  const pullRequest = await github.pullRequest(number);
  if (pullRequest.merged) return null;
  if (pullRequest.state !== "open" || pullRequest.base.ref !== MAIN_BRANCH || pullRequest.draft)
    return landingOutcome("notOpen", { number });
  if (pullRequest.head.sha !== head)
    return landingOutcome("headMoved", { number, now: pullRequest.head.sha });
  if (!(await github.passed(head))) return landingOutcome("notPassed", { head });
  return null;
}

/** Where the asked head stands: an outcome once it is settled, or null while it waits in `queue`. */
async function settled({ github, queue, number, head }) {
  if (queue.requests.some((request) => request.number === number && request.head === head))
    return null;
  const pullRequest = await github.pullRequest(number);
  if (pullRequest.merged) return landingOutcome("landed", { number });
  if (pullRequest.state !== "open" || pullRequest.head.sha !== head)
    return landingOutcome("headReplaced", { number });
  const status = await github.landingStatus(head);
  if (parseRequest(status)) return null;
  return landingOutcome("leftQueue", { head, reason: status?.description });
}

/** Asks for `head` of pull request `number`, approved in `review`, and drives the queue until it is settled. */
export async function requestAndDrive({
  github,
  number,
  head,
  review,
  template,
  readMainRed,
  log,
  sleep = defaultSleep,
}) {
  const refused = await refusalOf({ github, number, head, review });
  if (refused) return refused;
  // Asking again keeps the limit a failed landing gave the head.
  const standing = parseRequest(await github.landingStatus(head));
  if (standing?.review !== review)
    await github.writeStatus(
      head,
      "pending",
      requestDescription({ review, limit: standing?.limit }),
    );
  let waiting = 1;
  for (let failed = 0, refusedMerges = 0; ; await sleep(pauseFor(waiting))) {
    try {
      const queue = queueOf(await github.openPullRequests());
      waiting = queue.requests.length;
      const outcome = await settled({ github, queue, number, head });
      if (outcome) return outcome;
      const taken = await landingStep({ github, queue, readMainRed, template });
      log(stepLine(taken));
      failed = 0;
      refusedMerges = taken.step === "merge_refused" ? refusedMerges + 1 : 0;
      if (refusedMerges >= REFUSED_MERGES_LIMIT)
        return landingOutcome("mergeRefused", { landing: taken.landing, times: refusedMerges });
    } catch (error) {
      if (!(error instanceof GitHubCallError) || (failed += 1) >= FAILED_STEPS_LIMIT) throw error;
      log(failedStepLine(error.message));
    }
  }
}

/** Takes `head` out of the queue; a landing that holds it closes at the next step. */
export async function withdraw({ github, head }) {
  await github.writeStatus(head, "error", leftQueueDescription("withdrawn"));
  return landingOutcome("withdrawn", { head });
}
