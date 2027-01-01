// A `land` command on the GitHub double, through the loop and the turns the real one uses. Before each
// look the queue takes one step, as the landing step does on GitHub.
import { GitHubCallError } from "../../lib/ci-github-rest.mjs";
import { LandingGitError } from "../../lib/landing-git-merge.mjs";
import { driveLanding } from "../../lib/landing-loop.mjs";
import { queueOf } from "../../lib/landing-queue.mjs";
import { landingTurns } from "../../lib/landing-request.mjs";
import { landingStep } from "../../lib/landing-step.mjs";
import { approvedIn } from "./landing-github-double.mjs";

/**
 * Asks for `head` and drives the queue to the command's outcome; `sleep` runs between the steps.
 * The head is approved in `review` unless the caller's `readApproval` says otherwise.
 */
export function requestAndDrive({
  number,
  head,
  review,
  urgent,
  log,
  sleep,
  template,
  readMainRed,
  readProofStop,
  ...queue
}) {
  const { ask, turn } = landingTurns({ readApproval: approvedIn(review), ...queue, log });
  const { github, now } = queue;
  const step = async () => {
    try {
      const read = queueOf(await github.openPullRequests(), await github.loneBranches());
      await landingStep({ github, queue: read, readMainRed, readProofStop, template, now });
    } catch (error) {
      // The step's run fails, and the next one goes on.
      if (!(error instanceof GitHubCallError || error instanceof LandingGitError)) throw error;
    }
  };
  const driver = {
    start: () => ask({ number, head, review, urgent }),
    turn: async (state) => {
      await step();
      return turn(state);
    },
  };
  return driveLanding({ load: async () => driver, args: [], log, sleep });
}
