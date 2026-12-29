// One step of the landing queue (ADR-1047). Every requester runs the same steps, and all state is on
// GitHub, so any of them can go on where another stopped. Drivers that read the same queue build the
// same branch, which only one can create. When two landings open anyway, the lower number stays.
import { endAlone, settleSetAside } from "./landing-alone.mjs";
import { LandingGitError } from "./landing-git-merge.mjs";
import { nextBatch } from "./landing-order.mjs";
import { landingBranch, limitAfterFailure, mainMayBeRed } from "./landing-queue.mjs";
import { headWaitsLine, leftQueueDescription } from "./landing-notices.mjs";
import { landingBody, landingMembers, landingTitle } from "./landing-pull-request.mjs";
import { requeue, stillAsked } from "./landing-requeue.mjs";
import { landingVerdict } from "./landing-verdict.mjs";

// GitHub's merge states. `BLOCKED` covers a required check that is missing, running, failed, or
// held; `UNSTABLE` a failed check that `main` does not require; `UNKNOWN` one still being computed.
const MERGEABLE = new Set(["CLEAN", "UNSTABLE", "HAS_HOOKS"]);
const CONFLICTING = "DIRTY";
const NOT_COMPUTED = "UNKNOWN";

/**
 * After a landing whose checks ended without a pass: a head that was alone is judged by itself
 * (`endAlone`), the others land in smaller groups.
 */
async function splitEnded({ github, landing, members, ...end }) {
  if (members.length === 1) await endAlone({ github, member: members[0], landing, ...end });
  else {
    const limit = limitAfterFailure(members.length);
    const link = github.pullRequestUrl(landing.number);
    for (const { head, review } of members)
      await requeue({ github, head, request: { review, limit }, link });
  }
  await github.close(landing);
}

/** Merges a landing that passed, unless one of its heads was withdrawn under a write of the queue. */
async function mergePassed({ github, landing, members }) {
  if ((await stillAsked({ github, requests: members })).length < members.length) {
    await github.close(landing);
    return "members_changed";
  }
  return (await github.merge(landing.number, landing.head)) ? "merged" : "merge_refused";
}

/** Moves the open `landing` on; returns what happened. */
async function advance({ github, landing, requests, readMainRed, now }) {
  const { body, created_at: openedAt } = await github.pullRequest(landing.number);
  const members = landingMembers(body);
  const waiting = new Set(requests.map(({ head }) => head));
  if (!members?.length || members.some(({ head }) => !waiting.has(head))) {
    // A push, a withdrawal, or a merge of its own took a head out of the queue.
    await github.close(landing);
    return "members_changed";
  }
  if (landing.mergeState === CONFLICTING) {
    await github.close(landing);
    return "conflicts_with_main";
  }
  if (MERGEABLE.has(landing.mergeState)) {
    const joined = new Set(members.map(({ head }) => head));
    const requested = requests.filter(({ head }) => joined.has(head));
    return mergePassed({ github, landing, members: requested });
  }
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
    await github.close(landing);
    return "main_red";
  }
  const { reason, values } = verdict;
  await splitEnded({ github, landing, members, openedAt, reason, values, now: now() });
  return "split";
}

/** Joins `head`; the outcome is `unanswered` when Git could not say whether it conflicts. */
async function joinHead({ github, branch, head, message }) {
  try {
    return await github.join(branch, head, message);
  } catch (error) {
    if (!(error instanceof LandingGitError)) throw error;
    return { outcome: "unanswered", error };
  }
}

/** Asks for the head of `request` again as it stands, so that the heads asked for since go first. */
const letOthersFirst = (github, { number, head, review, limit, status }) =>
  requeue({
    github,
    head,
    request: { review, limit },
    link: status.targetUrl ?? github.pullRequestUrl(number),
  });

/**
 * Joins `batch` on `branch`; a head that conflicts with `main` itself leaves the queue. A head Git
 * gave no answer for waits for the next landing. When no other head joined, it fails the step, and
 * the heads outside the batch, if any wait (`othersWait`), go before it.
 */
async function joinBatch({ github, branch, batch, othersWait, log }) {
  const members = [];
  const leftOut = [];
  const unanswered = [];
  for (const request of batch) {
    const { number, head, title, branch: source } = request;
    const message = `Merge pull request #${number} from ${source}\n\n${title}`;
    const { outcome, status, error } = await joinHead({ github, branch, head, message });
    if (outcome === "joined") members.push(request);
    else if (outcome === "unanswered") unanswered.push({ request, error });
    else if (outcome === "refused")
      await github.writeStatus(head, "failure", leftQueueDescription("joinRefused", { status }));
    else if (outcome === "changed")
      await github.writeStatus(head, "failure", leftQueueDescription("mergeChanged"));
    else if (outcome === "conflicts" && members.length > 0) leftOut.push(request);
    else if (outcome === "conflicts")
      await github.writeStatus(head, "failure", leftQueueDescription("conflictsWithMain"));
  }
  if (members.length === 0 && unanswered.length > 0) {
    if (othersWait) for (const { request } of unanswered) await letOthersFirst(github, request);
    throw unanswered[0].error;
  }
  for (const { request, error } of unanswered)
    log(headWaitsLine({ number: request.number, cause: error.message }));
  return { members, leftOut: [...leftOut, ...unanswered.map(({ request }) => request)] };
}

async function openLanding({ github, requests, template, now, log }) {
  const batch = await stillAsked({ github, requests: nextBatch(requests) });
  if (batch.length === 0) return "nothing_to_join";
  const main = await github.mainHead();
  const branch = landingBranch({ batch, main, now: now() });
  if (!(await github.createBranch(branch, main))) return "opening_elsewhere";
  try {
    const { members, leftOut } = await joinBatch({
      ...{ github, branch, batch, log },
      othersWait: batch.length < requests.length,
    });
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

/** Takes the one step that `queue`, as just read, needs. Returns the step's name and the landing's number. */
export async function landingStep({
  github,
  queue,
  readMainRed,
  template,
  log = () => {},
  now = Date.now,
}) {
  const { requests, landings } = queue;
  const [landing, ...later] = landings;
  for (const duplicate of later) await github.close(duplicate);
  if (landing) {
    const step = await advance({ github, landing, requests, readMainRed, now });
    return { step, landing: landing.number };
  }
  if (requests.length === 0) return { step: "empty" };
  // A fix for a red `main` merges on its own pass; nothing else can pass until then.
  if (mainMayBeRed(readMainRed())) return { step: "main_red" };
  const isSetAside = ({ awaitsMain }) => awaitsMain !== undefined;
  await settleSetAside({ github, setAside: requests.filter(isSetAside), now: now() });
  const ready = requests.filter((request) => !isSetAside(request));
  if (ready.length === 0) return { step: "awaits_main" };
  return { step: await openLanding({ github, requests: ready, template, now, log }) };
}
