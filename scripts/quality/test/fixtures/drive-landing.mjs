// A `land` command on the GitHub double, through the loop and the turns the real one uses.
import { driveLanding } from "../../lib/landing-loop.mjs";
import { landingTurns } from "../../lib/landing-request.mjs";
import { approvedIn } from "./landing-github-double.mjs";

/**
 * Asks for `head` and drives the queue to the command's outcome; `sleep` runs between the steps.
 * The head is approved in `review` unless the caller's `readApproval` says otherwise.
 */
export function requestAndDrive({ number, head, review, urgent, log, sleep, ...queue }) {
  const { ask, turn } = landingTurns({ readApproval: approvedIn(review), ...queue, log });
  const driver = { start: () => ask({ number, head, review, urgent }), turn };
  return driveLanding({ load: async () => driver, args: [], log, sleep });
}
