// A requester's side of the landing queue (ADR-1047): asks for one head, then takes the queue's steps
// in turns until that head is on `main` or has left the queue. Between two turns everything it needs
// is in the `state` it answers, because the next turn may run a newer version of it (ADR-1080).
import { GitHubCallError } from "./ci-github-rest.mjs";
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { setAsideOutcome } from "./landing-alone.mjs";
import { approvalRefusal } from "./landing-approval.mjs";
import { LandingGitError } from "./landing-git-merge.mjs";
import {
  failedStepLine,
  landingOutcome,
  leftQueueDescription,
  stepLine,
} from "./landing-notices.mjs";
import {
  isWorkRecord,
  parseRequest,
  queueOf,
  requestDescription,
  urgentDescription,
} from "./landing-queue.mjs";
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

/** Why `head` cannot be asked for, or null. */
async function refusalOf({ github, readApproval, number, head, review, urgent, log }) {
  if (!isWorkRecord(review)) return landingOutcome("reviewMissing");
  if (urgent !== undefined && !isWorkRecord(urgent)) return landingOutcome("urgentUnnamed");
  const pullRequest = await github.pullRequest(number);
  if (pullRequest.merged) return null;
  if (pullRequest.state !== "open" || pullRequest.base.ref !== MAIN_BRANCH || pullRequest.draft)
    return landingOutcome("notOpen", { number });
  if (pullRequest.head.sha !== head)
    return landingOutcome("headMoved", { number, now: pullRequest.head.sha });
  return approvalRefusal({ readApproval, head, review, log });
}

/**
 * Where the asked head stands: an outcome once its requester has to act, or null while it waits in
 * `queue`. `heard` is the landing whose failure the requester knew when asking.
 */
async function settled({ github, queue, number, head, heard, now }) {
  const waits = queue.requests.find((entry) => entry.number === number && entry.head === head);
  if (waits) {
    const { awaitsMain } = waits;
    if (awaitsMain === undefined || awaitsMain === heard) return null;
    return setAsideOutcome({ github, number: awaitsMain, now: now() });
  }
  const pullRequest = await github.pullRequest(number);
  if (pullRequest.merged) return landingOutcome("landed", { number });
  if (pullRequest.state !== "open" || pullRequest.head.sha !== head)
    return landingOutcome("headReplaced", { number });
  const status = await github.landingStatus(head);
  if (parseRequest(status)) return null;
  return landingOutcome("leftQueue", { head, reason: status?.description });
}

/** The two turns of a request on the queue of `github`; `landing-loop.mjs` calls them. */
export function landingTurns({ github, readApproval, template, readMainRed, log, now = Date.now }) {
  return {
    /**
     * Asks for `head` of pull request `number`, approved in `review`. `urgent` names the record that
     * says why it goes first; the head stays urgent when it is asked for again without it.
     */
    async ask({ number, head, review, urgent }) {
      const refused = await refusalOf({
        github,
        readApproval,
        number,
        head,
        review,
        urgent,
        log,
      });
      if (refused) return { outcome: refused };
      // Asking again keeps what failed landings gave the head: its limit, or its wait for `main`.
      // It is written even when it changes nothing: only a requester's own word outlives a withdrawal.
      const standing = parseRequest(await github.landingStatus(head));
      // The head may be asked for while its own checks still run (ADR-1190).
      const awaitsPass = !(await github.passed(head));
      if (urgent) await github.markUrgent(head, urgentDescription(urgent));
      await github.writeStatus(
        head,
        "pending",
        requestDescription({ ...standing, review, awaitsPass }),
      );
      const heard = standing?.awaitsMain;
      if (heard !== undefined) {
        const { code, text } = await setAsideOutcome({ github, number: heard, now: now() });
        log(`${code}: ${text}`);
      }
      return { state: { number, head, heard }, pauseMs: 0 };
    },

    /** Takes one step of the queue for the head of `state`. */
    async turn({ number, head, heard, waiting = 1, failed = 0, refusedMerges = 0 }) {
      const next = (values) => {
        const state = { number, head, heard, waiting, failed: 0, refusedMerges, ...values };
        return { state, pauseMs: pauseFor(state.waiting) };
      };
      try {
        const queue = queueOf(await github.openPullRequests());
        const outcome = await settled({ github, queue, number, head, heard, now });
        if (outcome) return { outcome };
        const taken = await landingStep({ github, queue, readMainRed, template, log, now });
        log(stepLine(taken));
        const times = taken.step === "merge_refused" ? refusedMerges + 1 : 0;
        if (times >= REFUSED_MERGES_LIMIT)
          return { outcome: landingOutcome("mergeRefused", { landing: taken.landing, times }) };
        return next({ waiting: queue.requests.length, refusedMerges: times });
      } catch (error) {
        const times = failed + 1;
        const passing = error instanceof GitHubCallError || error instanceof LandingGitError;
        if (!passing || times >= FAILED_STEPS_LIMIT) throw error;
        log(failedStepLine(error.message));
        return next({ failed: times });
      }
    },
  };
}

/** Takes `head` out of the queue; a landing that holds it closes at the next step. */
export async function withdraw({ github, head }) {
  await github.writeStatus(head, "error", leftQueueDescription("withdrawn"));
  return landingOutcome("withdrawn", { head });
}
