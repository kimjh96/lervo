// A requester's side of the landing queue (ADR-1047): asks for one head, starts the landing step that
// moves the queue (ADR-1193), then watches in turns until that head is on `main` or has left the queue.
// Between two turns everything it needs is in the `state` it answers, because the next turn may run a
// newer version of it (ADR-1080).
import { GitHubCallError } from "./ci-github-rest.mjs";
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { setAsideOutcome } from "./landing-alone.mjs";
import { approvalRefusal } from "./landing-approval.mjs";
import { MERGEABLE } from "./landing-merge-state.mjs";
import {
  failedLookLine,
  landingOutcome,
  leftQueueDescription,
  releaseWaitsLine,
  waitsLine,
  workflowTextLine,
} from "./landing-notices.mjs";
import {
  isWorkRecord,
  landingNumber,
  parseRequest,
  queueOf,
  requestDescription,
  urgentDescription,
} from "./landing-queue.mjs";
import { isRelease } from "./landing-release.mjs";
import { requeue } from "./landing-requeue.mjs";
import { CANCELLED_RUN, PASSED_RUN, RUN_ENDED } from "./landing-verdict.mjs";
import { awaitsText, requestBeforeText, textBranch, writeText } from "./landing-workflow-text.mjs";

/** A landing takes about as long as one Code quality run, so a look every two minutes is enough. */
const LOOK_MS = 120_000;
/**
 * Every how many looks a requester starts the landing step itself. GitHub may start the step's own
 * timer late or skip it, and only one step runs at a time.
 */
const LOOKS_PER_START = 5;
/** How many looks in a row may fail before the command gives up; the request stays in the queue. */
const FAILED_LOOKS_LIMIT = 15;
/** How many looks in a row a landing may stand ready to merge before the command says so. */
const READY_LOOKS_LIMIT = 15;
/** How many landing steps in a row fail before a requester hears that the queue stands still. */
const FAILED_STEPS_LIMIT = 3;
/**
 * How often one command writes the merged workflow text of its head. Each change of the same file that
 * reaches `main` first makes the text old, and that happened less than once a day.
 */
const TEXTS_LIMIT = 5;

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
  const unapproved = approvalRefusal({ readApproval, head, review, log });
  if (unapproved) return unapproved;
  const release = isRelease({ branch: pullRequest.head.ref, tip: await github.tip(head) });
  return release && !(await github.releaseTagged(head))
    ? landingOutcome("releaseUntagged", { number, head })
    : null;
}

/**
 * Where the asked head stands: an outcome once its requester has to act, or null while it waits in
 * `queue`. `heard` is the run whose failure the requester knew when asking.
 */
async function settled({ github, queue, number, head, heard, now }) {
  const waits = queue.requests.find((entry) => entry.number === number && entry.head === head);
  if (waits) {
    const { awaitsMain } = waits;
    if (awaitsMain === undefined || awaitsMain === heard) return null;
    return setAsideOutcome({ github, runId: awaitsMain, now: now() });
  }
  const pullRequest = await github.pullRequest(number);
  if (pullRequest.merged) return landingOutcome("landed", { number });
  if (pullRequest.state !== "open" || pullRequest.head.sha !== head)
    return landingOutcome("headReplaced", { number });
  const status = await github.landingStatus(head);
  if (parseRequest(status)) return null;
  return { ...landingOutcome("leftQueue", { head, reason: status?.description }), left: true };
}

/**
 * Asks for `head` again with its merged workflow text written, when that is all it lacks. Its requester
 * may withdraw meanwhile, so this is written as the queue's word and covers no withdrawal.
 */
async function askedWithText({ github, number, head, log }) {
  if (!awaitsText(await github.landingStatus(head))) return false;
  const request = await requestBeforeText({ github, head });
  if (request === null || !(await writeText({ github, number, head }))) return false;
  await requeue({ github, head, request, link: github.pullRequestUrl(number) });
  log(workflowTextLine({ number, branch: textBranch(number) }));
  return true;
}

/** The newest landing step's page when the last `FAILED_STEPS_LIMIT` ended steps all failed, or null. */
async function brokenSteps(github) {
  const ended = (await github.stepRuns())
    .filter(({ status, conclusion }) => status === RUN_ENDED && conclusion !== CANCELLED_RUN)
    .slice(0, FAILED_STEPS_LIMIT);
  const broken =
    ended.length === FAILED_STEPS_LIMIT &&
    ended.every(({ conclusion }) => conclusion !== PASSED_RUN);
  return broken ? ended[0].html_url : null;
}

/** The two turns of a request on the queue of `github`; `landing-loop.mjs` calls them. */
export function landingTurns({ github, readApproval, log, now = Date.now }) {
  return {
    /**
     * Asks for `head` of pull request `number`, approved in `review`. `urgent` names the record that
     * says why it goes first; the head stays urgent when it is asked for again without it.
     */
    async ask({ number, head, review, urgent }) {
      const refused = await refusalOf({ github, readApproval, number, head, review, urgent, log });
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
        const { code, text } = await setAsideOutcome({ github, runId: heard, now: now() });
        log(`${code}: ${text}`);
      }
      return { state: { number, head, heard }, pauseMs: 0 };
    },

    /** Looks once where the head of `state` stands, and starts the landing step now and then. */
    async turn({ number, head, heard, looks = 0, failed = 0, ready = 0, texts = 0 }) {
      const next = (values) => ({
        state: { number, head, heard, looks: looks + 1, failed: 0, ready, texts, ...values },
        pauseMs: LOOK_MS,
      });
      try {
        const queue = queueOf(await github.openPullRequests(), await github.loneBranches());
        const outcome = await settled({ github, queue, number, head, heard, now });
        if (outcome) {
          if (texts < TEXTS_LIMIT && (await askedWithText({ github, number, head, log }))) {
            await github.startStep();
            return next({ texts: texts + 1 });
          }
          // Another `land` of the same head can have written the text and asked again meanwhile.
          if (outcome.left && parseRequest(await github.landingStatus(head))) return next({});
          // A `land` that was killed can have left one, so this does not ask who wrote it.
          await github.deleteBranch(textBranch(number));
          return { outcome };
        }
        if (looks % LOOKS_PER_START === 0) {
          const runUrl = await brokenSteps(github);
          if (runUrl) return { outcome: landingOutcome("stepsFail", { runUrl }) };
          await github.startStep();
        }
        const [landing] = queue.landings;
        const times = MERGEABLE.has(landing?.mergeState) ? ready + 1 : 0;
        if (times >= READY_LOOKS_LIMIT)
          return {
            outcome: landingOutcome("notMerged", { landing: landingNumber(landing), times }),
          };
        log(
          waitsLine({ landing: landing && landingNumber(landing), waiting: queue.requests.length }),
        );
        const release = queue.requests.find((entry) => entry.head === head && isRelease(entry));
        if (release)
          log(
            releaseWaitsLine({
              ...{ number, mergeState: release.mergeState },
              landing: landing && landingNumber(landing),
            }),
          );
        return next({ ready: times });
      } catch (error) {
        const times = failed + 1;
        if (!(error instanceof GitHubCallError) || times >= FAILED_LOOKS_LIMIT) throw error;
        log(failedLookLine(error.message));
        return next({ failed: times });
      }
    },
  };
}

/** Takes `head` out of the queue; a landing that holds it closes at the next step. */
export async function withdraw({ github, head }) {
  await github.writeStatus(head, "error", leftQueueDescription("withdrawn"));
  await github.startStep();
  return landingOutcome("withdrawn", { head });
}
