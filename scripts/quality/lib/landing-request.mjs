// A requester's side of the landing queue (ADR-1047): asks for one head, then takes the queue's steps
// until that head is on `main` or has left the queue.
import { GitHubCallError } from "./ci-github-rest.mjs";
import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { isReviewRecord, parseRequest, requestDescription } from "./landing-queue.mjs";
import { landingStep } from "./landing-step.mjs";

// A landing takes about as long as one Code quality run, so a step every two minutes is enough.
const STEP_MS = 120_000;
/** How many steps in a row may fail before the driver gives up; the request stays in the queue. */
const FAILED_STEPS_LIMIT = 15;
const defaultSleep = (ms) => new Promise((done) => setTimeout(done, ms));

const refusal = (code, text) => ({ code, text, exitCode: 2 });

/** Why `head` cannot be asked for, or null. */
async function refusalOf({ github, number, head, review }) {
  if (!isReviewRecord(review))
    return refusal("landing_review_missing", "Name the record that approved this exact head.");
  const pullRequest = await github.pullRequest(number);
  if (pullRequest.merged) return null;
  if (pullRequest.state !== "open" || pullRequest.base.ref !== MAIN_BRANCH || pullRequest.draft)
    return refusal(
      "landing_not_open",
      `#${number} is not an open, ready pull request into ${MAIN_BRANCH}.`,
    );
  if (pullRequest.head.sha !== head)
    return refusal(
      "landing_head_moved",
      `#${number} is on ${pullRequest.head.sha}. Ask for that head once it is approved.`,
    );
  if (!(await github.passed(head)))
    return refusal("landing_not_passed", `Code quality has not passed on ${head} yet.`);
  return null;
}

/** Where the asked head stands: an outcome once it is settled, or null while it waits. */
async function settled({ github, number, head }) {
  const pullRequest = await github.pullRequest(number);
  if (pullRequest.merged)
    return { code: "landing_landed", text: `#${number} is on ${MAIN_BRANCH}.`, exitCode: 0 };
  if (pullRequest.state !== "open" || pullRequest.head.sha !== head)
    return {
      code: "landing_head_replaced",
      text: `#${number} closed or moved on. Ask again for the new head once it is approved.`,
      exitCode: 4,
    };
  const status = await github.landingStatus(head);
  if (parseRequest(status)) return null;
  return {
    code: "landing_left_queue",
    text: status?.description ?? `No request is on ${head}. Ask again.`,
    exitCode: 3,
  };
}

/** Asks for `head` of pull request `number`, approved in `review`, and drives the queue until it is settled. */
export async function requestAndDrive({
  github,
  number,
  head,
  review,
  template,
  mainIsRed,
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
  for (let failed = 0; ; await sleep(STEP_MS)) {
    try {
      const outcome = await settled({ github, number, head });
      if (outcome) return outcome;
      const { step, landing } = await landingStep({ github, mainIsRed, template });
      log(`landing_step ${step}${landing ? ` #${landing}` : ""}`);
      failed = 0;
    } catch (error) {
      if (!(error instanceof GitHubCallError) || (failed += 1) >= FAILED_STEPS_LIMIT) throw error;
      log(`landing_step_failed: ${error.message}. The next step tries again.`);
    }
  }
}

/** Takes `head` out of the queue; a landing that holds it closes at the next step. */
export async function withdraw({ github, head }) {
  await github.writeStatus(head, "error", "landing_withdrawn: ask again to land this head.");
  return { code: "landing_withdrawn", text: `${head} left the queue.`, exitCode: 0 };
}
