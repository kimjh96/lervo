// One step of the landing queue (ADR-1047). Every requester runs the same steps, and all state is on
// GitHub, so any of them can go on where another stopped. When two open a landing at the same time,
// the lower number stays and the other closes.
import {
  LANDING_BRANCH_PREFIX,
  limitAfterFailure,
  mainMayBeRed,
  nextBatch,
  queueOf,
  requestDescription,
} from "./landing-queue.mjs";
import { leftQueueDescription } from "./landing-notices.mjs";
import { landingBody, landingMembers, landingTitle } from "./landing-pull-request.mjs";
import { landingVerdict } from "./landing-verdict.mjs";

// GitHub's merge states. `BLOCKED` covers a required check that is missing, running, failed, or
// held; `UNSTABLE` a failed check that `main` does not require; `UNKNOWN` one still being computed.
const MERGEABLE = new Set(["CLEAN", "UNSTABLE", "HAS_HOOKS"]);
const CONFLICTING = "DIRTY";
const NOT_COMPUTED = "UNKNOWN";

/**
 * After a landing whose checks ended without a pass: a head that was alone leaves the queue for
 * `reason`, the others land in smaller groups.
 */
async function splitEnded({ github, landing, members, reason, values }) {
  if (members.length === 1) {
    await github.writeStatus(
      members[0].head,
      "failure",
      leftQueueDescription(reason, { number: landing.number, ...values }),
    );
  } else {
    const limit = limitAfterFailure(members.length);
    for (const { head, review } of members)
      await github.writeStatus(head, "pending", requestDescription({ review, limit }));
  }
  await github.close(landing.number, landing.branch);
}

/** Moves the open `landing` on; returns what happened. */
async function advance({ github, landing, requests, readMainRed, now }) {
  const { body, created_at: openedAt } = await github.pullRequest(landing.number);
  const members = landingMembers(body);
  const waiting = new Set(requests.map(({ head }) => head));
  if (!members?.length || members.some(({ head }) => !waiting.has(head))) {
    // A push, a withdrawal, or a merge of its own took a head out of the queue.
    await github.close(landing.number, landing.branch);
    return "members_changed";
  }
  if (landing.mergeState === CONFLICTING) {
    await github.close(landing.number, landing.branch);
    return "conflicts_with_main";
  }
  if (MERGEABLE.has(landing.mergeState))
    return (await github.merge(landing.number, landing.head)) ? "merged" : "merge_refused";
  // A run also fails when `main` conflicts, so the failure is read only once GitHub ruled that out.
  if (landing.mergeState === NOT_COMPUTED) return "verifying";
  const run = await github.newestRun(landing.head);
  const checks = await github.requiredChecks(landing.number);
  let verdict = landingVerdict({ run, checks, openedAt, now: now() });
  if (verdict.state === "stopped") {
    if (await github.rerun(run.id)) return "reran";
    verdict = verdict.refused;
  }
  if (verdict.state === "verifying") return "verifying";
  if (mainMayBeRed(readMainRed())) {
    // The end may be `main`'s own, so it says nothing about these heads.
    await github.close(landing.number, landing.branch);
    return "main_red";
  }
  const { reason, values } = verdict;
  await splitEnded({ github, landing, members, reason, values });
  return "split";
}

/** Joins `batch` on `branch`; a head GitHub cannot merge into `main` itself leaves the queue. */
async function joinBatch({ github, branch, batch }) {
  const members = [];
  const leftOut = [];
  for (const request of batch) {
    const { number, head, title, branch: source } = request;
    const message = `Merge pull request #${number} from ${source}\n\n${title}`;
    const { outcome, status } = await github.join(branch, head, message);
    if (outcome === "joined") members.push(request);
    else if (outcome === "refused")
      await github.writeStatus(head, "failure", leftQueueDescription("joinRefused", { status }));
    else if (outcome === "conflicts" && members.length > 0) leftOut.push(request);
    else if (outcome === "conflicts")
      await github.writeStatus(head, "failure", leftQueueDescription("conflictsWithMain"));
  }
  return { members, leftOut };
}

async function openLanding({ github, requests, template, now }) {
  const batch = nextBatch(requests);
  const main = await github.mainHead();
  const branch = `${LANDING_BRANCH_PREFIX}${batch[0].number}-${now().toString(36)}`;
  await github.createBranch(branch, main);
  try {
    const { members, leftOut } = await joinBatch({ github, branch, batch });
    // Every head is on `main` already, or none merges with it.
    if (members.length === 0) {
      await github.deleteBranch(branch);
      return "nothing_to_join";
    }
    await github.open({
      branch,
      title: landingTitle(members),
      body: landingBody({ template, members, leftOut, main }),
    });
    return "opened";
  } catch (error) {
    await github.deleteBranch(branch);
    throw error;
  }
}

/** Reads the queue and takes the one step it needs. Returns the step's name and the landing's number. */
export async function landingStep({ github, readMainRed, template, now = Date.now }) {
  const { requests, landings } = queueOf(await github.openPullRequests());
  const [landing, ...later] = landings;
  for (const { number, branch } of later) await github.close(number, branch);
  if (landing) {
    const step = await advance({ github, landing, requests, readMainRed, now });
    return { step, landing: landing.number };
  }
  if (requests.length === 0) return { step: "empty" };
  // A fix for a red `main` merges on its own pass; nothing else can pass until then.
  if (mainMayBeRed(readMainRed())) return { step: "main_red" };
  return { step: await openLanding({ github, requests, template, now }) };
}
