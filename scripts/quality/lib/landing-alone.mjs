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

/**
 * Takes the head `member` out of the queue, or sets it aside while `main` may be the cause. `values`
 * are those of the verdict, and the `number` of the landing's pull request when it has one.
 */
export async function endAlone({ github, member, openedAt, reason, values, now }) {
  const { head, review } = member;
  const window = { from: openedAt, to: new Date(now).toISOString(), now };
  const cleared =
    !MAIN_CAN_CAUSE.has(reason) ||
    values.runId === undefined ||
    mainState({ runs: await github.mainRuns(), ...window }) === MAIN_STATE.passed;
  if (cleared) return leave(github, head, reason, values);
  const request = { review, awaitsMain: values.runId };
  return requeue({ github, head, request, link: values.runUrl });
}

/** Why the check `run` of a closed landing failed, as its head's status says it. */
function endOf({ run, now }) {
  const verdict = landingVerdict({ run, checks: [], openedAt: run.created_at, now });
  if (verdict.state === "ended") return verdict;
  // Only a failure sets a head aside, so a run that no longer names its cause still failed.
  return { reason: "checksFailed", values: { runUrl: run.html_url, runId: run.id } };
}

/** What the requester of a head hears that was set aside after the check `runId` of its landing. */
export async function setAsideOutcome({ github, runId, now }) {
  const run = await github.checkRun(runId);
  const { reason, values } = endOf({ run, now });
  const end = leftQueueDescription(reason, { ...values, runUrl: "" }).trim();
  return landingOutcome("setAside", { end, link: run.html_url });
}

/** Decides for each head of `setAside` that `main`'s runs now settle; the others stay. */
export async function settleSetAside({ github, setAside, now }) {
  if (setAside.length === 0) return;
  const runs = await github.mainRuns();
  for (const { head, review, awaitsMain: runId } of setAside) {
    const run = await github.checkRun(runId);
    const state = mainState({ runs, from: run.created_at, to: run.updated_at, now });
    if (state === MAIN_STATE.passed) {
      const { reason, values } = endOf({ run, now });
      await leave(github, head, reason, values);
    } else if (state === MAIN_STATE.repaired)
      // Nothing speaks against the head any more, so it lands with the others again.
      await requeue({ github, head, request: { review }, link: run.html_url });
    else if (state === MAIN_STATE.unverified)
      await leave(github, head, "mainUnverified", { runId });
  }
}
