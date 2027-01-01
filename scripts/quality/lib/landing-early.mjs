// The heads that asked to land before their own checks passed (ADR-1190). Such a head stays in the
// queue and holds back no other. It lands with the others once it passed, and leaves the queue when its
// checks ended without a pass, so nobody has to watch it to ask at the right moment.
import { leftQueueDescription } from "./landing-notices.mjs";
import { requeue } from "./landing-requeue.mjs";
import { landingVerdict } from "./landing-verdict.mjs";

/** GitHub's merge state of a pull request that conflicts with `main`; it starts no run for one. */
const CONFLICTING = "DIRTY";

/** How the checks of a head that has not passed stand, as those of a landing do. */
async function verdictOn({ github, request, now }) {
  const { number, head, askedAt } = request;
  const run = await github.newestRun(head);
  if (!run && request.mergeState === CONFLICTING)
    return { state: "ended", reason: "conflictsWithMain" };
  const checks = await github.requiredChecks(number);
  const verdict = landingVerdict({ run, checks, openedAt: askedAt, now });
  if (verdict.state !== "stopped") return verdict;
  return (await github.rerun(run.id)) ? { state: "verifying" } : verdict.refused;
}

/** Decides for each head of `early` whose checks have ended; the others stay. */
export async function settleEarly({ github, early, now }) {
  for (const request of early) {
    const { number, head, review, checking } = request;
    // The queue's one read shows this, so a head in its checks costs no call of its own.
    if (checking) continue;
    const link = github.pullRequestUrl(number);
    if (await github.passed(head)) {
      await requeue({ github, head, request: { review }, link });
      continue;
    }
    const { state, reason, values } = await verdictOn({ github, request, now });
    if (state !== "ended") continue;
    const description =
      reason === "conflictsWithMain"
        ? leftQueueDescription(reason)
        : leftQueueDescription("headNotPassed", { reason, values });
    await github.writeStatus(head, "failure", description);
  }
}
