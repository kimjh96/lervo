// One step of the landing queue (ADR-1047). Every requester runs the same steps, and all state is on
// GitHub, so any of them can go on where another stopped. Drivers that read the same queue build the
// same branch, which only one can create. When two landings open anyway, the lower number stays.
import { endAlone, settleSetAside } from "./landing-alone.mjs";
import { followChecks } from "./landing-checks-end.mjs";
import { settleEarly } from "./landing-early.mjs";
import { LandingGitError } from "./landing-git-merge.mjs";
import { conflictOf, endLeftOut } from "./landing-left-out.mjs";
import { advanceLone } from "./landing-lone.mjs";
import { CONFLICTING, MERGEABLE, NOT_COMPUTED } from "./landing-merge-state.mjs";
import { nextBatch } from "./landing-order.mjs";
import { landingBranch, landingNumber, limitAfterFailure, mainMayBeRed } from "./landing-queue.mjs";
import { headWaitsLine, leftQueueDescription, mergeRefusedLine } from "./landing-notices.mjs";
import { landingBody, landingMain, landingMembers, landingTitle } from "./landing-pull-request.mjs";
import { isRelease, mergeRelease, RELEASE_WAITS } from "./landing-release.mjs";
import { requeue, stillAsked } from "./landing-requeue.mjs";
import { stoppedProofStep } from "./landing-stopped-proofs.mjs";
import { CHECK_ENDING, RUN_ENDED } from "./landing-verdict.mjs";

/** How long GitHub may refuse the merge of one landing before it closes, so that the others go on. */
export const MERGE_REFUSED_LIMIT_MS = 10 * 60_000;
/** The state of the landing status on a landing's own head, from its first refused merge on. */
const MERGE_REFUSED_STATE = "failure";
/** No head of a batch is left to join: each is on `main`, was withdrawn, or conflicts with it. */
const NOTHING_TO_JOIN = "nothing_to_join";
/** The steps after which the heads of a batch are on their way to `main`, or there. */
const LANDS = new Set(["opened", "merged"]);
/** Git could not say whether a head conflicts: of one join, or of a batch no head of which joined. */
const UNANSWERED = "unanswered";

/**
 * After a landing that cannot merge: a head that was alone is judged by itself
 * (`endAlone`), the others land in smaller groups.
 */
async function splitEnded({ github, landing, members, ...end }) {
  if (members.length === 1) await endAlone({ github, member: members[0], ...end });
  else {
    const limit = limitAfterFailure(members.length);
    const link = github.pullRequestUrl(landing.number);
    for (const { head, review } of members)
      await requeue({ github, head, request: { review, limit }, link });
  }
  await github.close(landing);
}

/**
 * After GitHub refused the merge of a landing that passed. The refusal may pass, so the first one is
 * marked on the landing's own head, and only one that comes `MERGE_REFUSED_LIMIT_MS` later ends the
 * landing. The next heads then land without the one that GitHub refuses.
 */
async function endRefused({ github, landing, members, refused, openedAt, now }) {
  const { number, head, status: mark } = landing;
  const marked = String(mark?.state).toLowerCase() === MERGE_REFUSED_STATE;
  const reason = "mergeRefused";
  const values = { status: refused.status };
  if (!marked)
    await github.writeStatus(
      head,
      MERGE_REFUSED_STATE,
      leftQueueDescription(reason, { number, ...values }),
    );
  if (!marked || now - Date.parse(mark.createdAt) < MERGE_REFUSED_LIMIT_MS)
    return { step: "merge_refused" };
  const named = { number, ...values };
  await splitEnded({ github, landing, members, openedAt, reason, values: named, now });
  return { step: "split" };
}

/** Merges a landing that passed, unless one of its heads was withdrawn under a write of the queue. */
async function mergePassed({ github, landing, members, openedAt, now, log }) {
  if ((await stillAsked({ github, requests: members })).length < members.length) {
    await github.close(landing);
    return { step: "members_changed" };
  }
  const { refused, commit } = await github.merge(landing.number, landing.head);
  if (!refused) {
    // `main` holds the branch now, and nothing reads it any more.
    await github.deleteBranch(landing.branch);
    return { step: "merged", commit };
  }
  log(mergeRefusedLine({ landing: landing.number, cause: refused.cause }));
  return endRefused({ github, landing, members, refused, openedAt, now: now() });
}

/** Moves the open `landing` with a pull request on; returns the step taken, and the `commit` of `main` that it made. */
async function advance({ github, landing, requests, readMainRed, readProofStop, now, log }) {
  const { body, created_at: openedAt } = await github.pullRequest(landing.number);
  const members = landingMembers(body);
  const waiting = new Set(requests.map(({ head }) => head));
  if (!members?.length || members.some(({ head }) => !waiting.has(head))) {
    // A push, a withdrawal, or a merge of its own took a head out of the queue.
    await github.close(landing);
    return { step: "members_changed" };
  }
  if (landing.mergeState === CONFLICTING) {
    await github.close(landing);
    return { step: "conflicts_with_main" };
  }
  const main = await github.mainHead();
  if (landingMain(body) !== main) {
    // Its checks verified a tree that merging it would no longer give.
    await github.close(landing);
    return { step: "main_moved" };
  }
  if (MERGEABLE.has(landing.mergeState)) {
    // A push to `main` takes over only the pass of a run that ended, and jobs follow the required one.
    const passed = await github.newestCheck(landing.head);
    if (passed && passed.status !== RUN_ENDED) return { step: CHECK_ENDING };
    const stop = readProofStop(main);
    const before = await stoppedProofStep({ github, landing, run: passed, stop, now: now() });
    if (before !== null) return { step: before };
    const joined = new Set(members.map(({ head }) => head));
    const requested = requests.filter(({ head }) => joined.has(head));
    return mergePassed({ github, landing, members: requested, openedAt, now, log });
  }
  // A run also fails when `main` conflicts, so the failure is read only once GitHub ruled that out.
  if (landing.mergeState === NOT_COMPUTED) return { step: "verifying" };
  const run = await github.newestCheck(landing.head);
  const checks = await github.requiredChecks(landing.number);
  const { step, ended } = await followChecks({
    ...{ github, landing, run, checks, main, openedAt },
    now: now(),
  });
  if (step) return { step };
  if (mainMayBeRed(readMainRed())) {
    // The end may be `main`'s own, so it says nothing about these heads.
    await github.close(landing);
    return { step: "main_red" };
  }
  const values = { number: landing.number, ...ended.values };
  const { reason } = ended;
  await splitEnded({ github, landing, members, openedAt, reason, values, now: now() });
  return { step: "split" };
}

/** Joins `head`; the outcome is `UNANSWERED` when Git could not say whether it conflicts. */
async function joinHead({ github, branch, head, message }) {
  try {
    return await github.join(branch, head, message);
  } catch (error) {
    if (!(error instanceof LandingGitError)) throw error;
    return { outcome: UNANSWERED, error };
  }
}

/**
 * Joins `batch` on `branch`, which stands on `main`; a head that conflicts with `main` itself leaves
 * the queue. Those that conflict with a head before them are `leftOut`, each with what it conflicts
 * with. A head Git gave no answer for waits for the next landing.
 */
async function joinBatch({ github, branch, batch, main }) {
  const members = [];
  const leftOut = [];
  const unanswered = [];
  for (const request of batch) {
    const { number, head, title, branch: source } = request;
    const message = `Merge pull request #${number} from ${source}\n\n${title}`;
    const { outcome, status, error } = await joinHead({ github, branch, head, message });
    if (outcome === "joined") members.push(request);
    else if (outcome === UNANSWERED) unanswered.push({ request, error });
    else if (outcome === "refused")
      await github.writeStatus(head, "failure", leftQueueDescription("joinRefused", { status }));
    else if (outcome === "workflow_text")
      // With a link this is the queue's word, so a withdrawal it covers still counts.
      await github.writeStatus(
        head,
        "failure",
        leftQueueDescription("workflowText"),
        github.pullRequestUrl(number),
      );
    else if (outcome === "changed")
      await github.writeStatus(head, "failure", leftQueueDescription("mergeChanged"));
    else if (outcome === "conflicts") {
      const conflict = await conflictOf({ github, head, members, main });
      if (conflict.error) unanswered.push({ request, error: conflict.error });
      else if (conflict.withMain)
        await github.writeStatus(head, "failure", leftQueueDescription("conflictsWithMain"));
      else leftOut.push({ number, head, ...conflict });
    }
  }
  return { members, leftOut, unanswered };
}

/** Merges a head that is alone in its batch and whose own run already verified it on `main`. */
async function mergeUnchecked({ github, request, main, log }) {
  const { number, head, mergeState } = request;
  if (!MERGEABLE.has(mergeState)) return null;
  if (!(await github.passedAsLanding({ number, head, main }))) return null;
  const { refused, commit } = await github.merge(number, head);
  if (!refused) return { step: "merged", commit };
  log(mergeRefusedLine({ landing: number, cause: refused.cause }));
  return null;
}

/**
 * Opens a landing of the heads of `picked` that still ask for one. Returns what happened, with the
 * `commit` of `main` when a head merged at once, and the heads Git gave no answer for.
 */
async function openBatch({ github, picked, template, now, log }) {
  const batch = await stillAsked({ github, requests: picked });
  if (batch.length === 0) return { step: NOTHING_TO_JOIN, unanswered: [] };
  const main = await github.mainHead();
  const merged =
    batch.length === 1 ? await mergeUnchecked({ github, request: batch[0], main, log }) : null;
  if (merged) return { ...merged, unanswered: [] };
  const branch = landingBranch({ batch, main, now: now() });
  if (!(await github.createBranch(branch, main)))
    return { step: "opening_elsewhere", unanswered: [] };
  let head;
  let unanswered;
  let left;
  try {
    const joined = await joinBatch({ github, branch, batch, main });
    const { members, leftOut } = joined;
    unanswered = joined.unanswered;
    // Every head is on `main` already, or none merges with it, or Git answered for none.
    if (members.length === 0) {
      await github.deleteBranch(branch);
      return { step: unanswered.length > 0 ? UNANSWERED : NOTHING_TO_JOIN, unanswered };
    }
    if (members.length === 1 && batch.length > 1) {
      // One head lands on a branch of its own kind, which needs no pull request (ADR-1214).
      await github.deleteBranch(branch);
      const alone = await openBatch({ github, picked: members, template, now, log });
      if (LANDS.has(alone.step)) await endLeftOut({ github, leftOut });
      return { ...alone, unanswered: [...unanswered, ...alone.unanswered] };
    }
    if (members.length === 1) head = await github.branchHead(branch);
    else {
      const untold = unanswered.map(({ request }) => request);
      head = await github.open({
        branch,
        title: landingTitle(members),
        body: landingBody({ template, members, leftOut, unanswered: untold, main }),
      });
    }
    left = leftOut;
  } catch (error) {
    await github.deleteBranch(branch);
    throw error;
  }
  // The landing stands now. When one of these fails, the next step starts the check.
  await endLeftOut({ github, leftOut: left });
  await github.startCheck({ branch, head, main });
  return { step: "opened", unanswered };
}

/**
 * Opens the next landing. A batch Git gave no answer for is passed over within the step, whatever put
 * it first, so it keeps its turn and holds back no other head. The step fails when no batch is left.
 * So is one with nothing to join: GitHub lists the heads of a merge as open for some seconds after it.
 */
async function openLanding({ requests, log, ...rest }) {
  const picked = nextBatch(requests);
  const { step, commit, unanswered } = await openBatch({ picked, log, ...rest });
  const others = requests.filter((request) => !picked.includes(request));
  if (step === UNANSWERED && others.length === 0) throw unanswered[0].error;
  for (const { request, error } of unanswered)
    log(headWaitsLine({ number: request.number, cause: error.message }));
  const passedOver = step === UNANSWERED || step === NOTHING_TO_JOIN;
  return passedOver && others.length > 0
    ? openLanding({ requests: others, log, ...rest })
    : { step, commit };
}

/**
 * Takes the one step that `queue`, as just read, needs. Returns the step's name, the landing's number,
 * and the `commit` of `main` that a merge made. `pause()` waits before a refused release is tried again.
 */
export async function landingStep({
  github,
  queue,
  readMainRed,
  readProofStop,
  template,
  log = () => {},
  now = Date.now,
  pause = async () => {},
}) {
  const { requests: asked, landings } = queue;
  const requests = asked.filter(({ awaitsPass }) => !awaitsPass);
  // A red `main` fails the checks of every head on it, so their end says nothing until it is repaired.
  if (requests.length < asked.length && !mainMayBeRed(readMainRed()))
    await settleEarly({ github, early: asked.filter((entry) => entry.awaitsPass), now: now() });
  const [landing, ...later] = landings;
  for (const duplicate of later) await github.close(duplicate);
  if (landing) {
    const move = landing.number === undefined ? advanceLone : advance;
    const reads = { readMainRed, readProofStop };
    const taken = await move({ github, landing, requests, ...reads, template, now, log });
    return { ...taken, landing: landingNumber(landing) };
  }
  if (requests.length === 0) return { step: asked.length === 0 ? "empty" : "awaits_pass" };
  // A fix for a red `main` merges on its own pass; nothing else can pass until then.
  if (mainMayBeRed(readMainRed())) return { step: "main_red" };
  const isSetAside = ({ awaitsMain }) => awaitsMain !== undefined;
  await settleSetAside({ github, setAside: requests.filter(isSetAside), now: now() });
  const ready = requests.filter((request) => !isSetAside(request));
  if (ready.length === 0) return { step: "awaits_main" };
  // Now no landing is open whose check this merge would throw away.
  const released = await mergeRelease({ github, releases: ready.filter(isRelease), log, pause });
  if (released) return released;
  const others = ready.filter((request) => !isRelease(request));
  if (others.length === 0) return { step: RELEASE_WAITS };
  return openLanding({ github, requests: others, template, now, log });
}
