// What happens to a head whose landing failed with no other head in it (ADR-1047, decision 6). The
// failure is the head's own only when `main` passed. Until that is known the head is set aside: it
// stays in the queue, and the other heads land without waiting for it.
import { MAIN_STATE, mainState } from "./landing-main.mjs";
import { landingOutcome, leftQueueDescription } from "./landing-notices.mjs";
import { requeue } from "./landing-requeue.mjs";
import { landingVerdict } from "./landing-verdict.mjs";

/** The ends a broken `main` can cause; the others say nothing about the tested code. */
const MAIN_CAN_CAUSE = new Set(["checksFailed", "jobTimedOut"]);

const leave = (github, head, reason, values) =>
  github.writeStatus(head, "failure", leftQueueDescription(reason, values));

/** Takes the head `member` out of the queue, or sets it aside while `main` may be the cause. */
export async function endAlone({ github, member, landing, openedAt, reason, values, now }) {
  const { head, review } = member;
  const window = { from: openedAt, to: new Date(now).toISOString(), now };
  const cleared =
    !MAIN_CAN_CAUSE.has(reason) ||
    mainState({ runs: await github.mainRuns(), ...window }) === MAIN_STATE.passed;
  if (cleared) return leave(github, head, reason, { number: landing.number, ...values });
  const link = values.runUrl || github.pullRequestUrl(landing.number);
  return requeue({ github, head, request: { review, awaitsMain: landing.number }, link });
}

/** Why the closed landing `number` failed, read from GitHub again, as its head's status says it. */
async function endOf({ github, number, pullRequest, now }) {
  const run = await github.newestCheck(pullRequest.head.sha);
  const checks = await github.requiredChecks(number);
  const verdict = landingVerdict({ run, checks, openedAt: pullRequest.created_at, now });
  if (verdict.state === "ended") return verdict;
  // Only a failure sets a head aside, so a run that no longer names its cause still failed.
  return { reason: "checksFailed", values: { runUrl: run?.html_url ?? "" } };
}

/** What the requester of a head hears that was set aside after the landing `number`. */
export async function setAsideOutcome({ github, number, now }) {
  const pullRequest = await github.pullRequest(number);
  const { reason, values } = await endOf({ github, number, pullRequest, now });
  const link = values.runUrl || github.pullRequestUrl(number);
  const end = leftQueueDescription(reason, { number, ...values, runUrl: "" }).trim();
  return landingOutcome("setAside", { end, link });
}

/** Decides for each head of `setAside` that `main`'s runs now settle; the others stay. */
export async function settleSetAside({ github, setAside, now }) {
  if (setAside.length === 0) return;
  const runs = await github.mainRuns();
  for (const { head, review, awaitsMain: number } of setAside) {
    const pullRequest = await github.pullRequest(number);
    const { created_at: from, closed_at: closedAt } = pullRequest;
    const to = closedAt ?? new Date(now).toISOString();
    const state = mainState({ runs, from, to, now });
    if (state === MAIN_STATE.passed) {
      const { reason, values } = await endOf({ github, number, pullRequest, now });
      await leave(github, head, reason, { number, ...values });
    } else if (state === MAIN_STATE.repaired)
      // Nothing speaks against the head any more, so it lands with the others again.
      await requeue({ github, head, request: { review }, link: github.pullRequestUrl(number) });
    else if (state === MAIN_STATE.unverified)
      await leave(github, head, "mainUnverified", { number });
  }
}
