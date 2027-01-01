// One step of the landing queue (ADR-1047). Every requester runs the same steps, and all state is on
// GitHub, so any of them can go on where another stopped. Drivers that read the same queue build the
// same branch, which only one can create. When two landings open anyway, the lower number stays.
import { endAlone, settleSetAside } from "./landing-alone.mjs";
import { LandingGitError } from "./landing-git-merge.mjs";
import { settleEarly } from "./landing-early.mjs";
import { nextBatch } from "./landing-order.mjs";
import { landingBranch, limitAfterFailure, mainMayBeRed } from "./landing-queue.mjs";
import { headWaitsLine, leftQueueDescription, mergeRefusedLine } from "./landing-notices.mjs";
import { landingBody, landingMain, landingMembers, landingTitle } from "./landing-pull-request.mjs";
import { requeue, stillAsked } from "./landing-requeue.mjs";
import { landingVerdict, RUN_ENDED } from "./landing-verdict.mjs";

// GitHub's merge states. `BLOCKED` covers a required check that is missing, running, failed, or
// held; `UNSTABLE` a failed check that `main` does not require; `UNKNOWN` one still being computed.
export const MERGEABLE = new Set(["CLEAN", "UNSTABLE", "HAS_HOOKS"]);
const CONFLICTING = "DIRTY";
const NOT_COMPUTED = "UNKNOWN";
/** The step while a landing passed and the run of its check goes on. */
export const CHECK_ENDING = "check_ending";
/** The step that closes a landing because proofs its check relied on were stopped (ADR-1215). */
export const PROOFS_STOPPED = "proofs_stopped";
/** The step while nobody can read whether proofs are stopped. */
const PROOF_STOP_UNREAD = "proof_stop_unread";
/** How long GitHub may refuse the merge of one landing before it closes, so that the others go on. */
export const MERGE_REFUSED_LIMIT_MS = 10 * 60_000;
/** How long after its check a landing waits for a stop that does not read, before it closes. */
export const PROOF_STOP_UNREAD_LIMIT_MS = 10 * 60_000;
/** The state of the landing status on a landing's own head, from its first refused merge on. */
const MERGE_REFUSED_STATE = "failure";
/** No head of a batch is left to join: each is on `main`, was withdrawn, or conflicts with it. */
const NOTHING_TO_JOIN = "nothing_to_join";
/** Git could not say whether a head conflicts: of one join, or of a batch no head of which joined. */
const UNANSWERED = "unanswered";

/**
 * After a landing that cannot merge: a head that was alone is judged by itself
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
  await splitEnded({ github, landing, members, openedAt, reason, values, now });
  return { step: "split" };
}

/**
 * The step that stands before the merge of a landing whose check `run` left tests out, or `null`. A
 * choice on a stopped tree leaves nothing out, so one that did was made before `stop` (ADR-1183,
 * decision 10), however often its run was tried again. A stop that does not read may be read soon; after
 * the limit the landing closes, since the choice of the next one then leaves nothing out either.
 */
async function stoppedProofStep({ github, run, stop, now }) {
  if (stop === null || run === null || !(await github.leftProvenOut(run))) return null;
  const waits = !stop.read && now - Date.parse(run.updated_at) < PROOF_STOP_UNREAD_LIMIT_MS;
  return waits ? PROOF_STOP_UNREAD : PROOFS_STOPPED;
}

/** Merges a landing that passed, unless one of its heads was withdrawn under a write of the queue. */
async function mergePassed({ github, landing, members, openedAt, now, log }) {
  if ((await stillAsked({ github, requests: members })).length < members.length) {
    await github.close(landing);
    return { step: "members_changed" };
  }
  const { refused, commit } = await github.merge(landing.number, landing.head);
  if (!refused) return { step: "merged", commit };
  log(mergeRefusedLine({ landing: landing.number, cause: refused.cause }));
  return endRefused({ github, landing, members, refused, openedAt, now: now() });
}

/** Moves the open `landing` on; returns the step taken, and the `commit` of `main` that it made. */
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
    const before = await stoppedProofStep({
      github,
      run: passed,
      stop: readProofStop(main),
      now: now(),
    });
    // The heads still ask, and the check of their next landing tests everything.
    if (before === PROOFS_STOPPED) await github.close(landing);
    if (before !== null) return { step: before };
    const joined = new Set(members.map(({ head }) => head));
    const requested = requests.filter(({ head }) => joined.has(head));
    return mergePassed({ github, landing, members: requested, openedAt, now, log });
  }
  // A run also fails when `main` conflicts, so the failure is read only once GitHub ruled that out.
  if (landing.mergeState === NOT_COMPUTED) return { step: "verifying" };
  const run = await github.newestCheck(landing.head);
  const checks = await github.requiredChecks(landing.number);
  let verdict = landingVerdict({ run, checks, openedAt, now: now() });
  if (verdict.state === "stopped") {
    if (await github.rerun(run.id)) return { step: "reran" };
    verdict = verdict.refused;
  }
  const waits = verdict.state === "verifying";
  if (!run && (waits || verdict.reason === "checksSilent")) {
    // The step that opened it was cut off before it started the check, however long ago.
    try {
      await github.startCheck({ branch: landing.branch, head: landing.head, main });
      return { step: "check_started" };
    } catch (error) {
      if (waits) throw error;
    }
  }
  if (waits) return { step: "verifying" };
  if (mainMayBeRed(readMainRed())) {
    // The end may be `main`'s own, so it says nothing about these heads.
    await github.close(landing);
    return { step: "main_red" };
  }
  const { reason, values } = verdict;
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
 * Joins `batch` on `branch`; a head that conflicts with `main` itself leaves the queue. A head Git
 * gave no answer for waits for the next landing.
 */
async function joinBatch({ github, branch, batch }) {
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
    else if (outcome === "conflicts" && members.length > 0) leftOut.push(request);
    else if (outcome === "conflicts")
      await github.writeStatus(head, "failure", leftQueueDescription("conflictsWithMain"));
  }
  return { members, leftOut, unanswered };
}

/**
 * Opens a landing of the heads of `picked` that still ask for one. Returns what happened, and the
 * heads Git gave no answer for.
 */
async function openBatch({ github, picked, template, now }) {
  const batch = await stillAsked({ github, requests: picked });
  if (batch.length === 0) return { step: NOTHING_TO_JOIN, unanswered: [] };
  const main = await github.mainHead();
  const branch = landingBranch({ batch, main, now: now() });
  if (!(await github.createBranch(branch, main)))
    return { step: "opening_elsewhere", unanswered: [] };
  let head;
  let unanswered;
  try {
    const joined = await joinBatch({ github, branch, batch });
    const { members, leftOut } = joined;
    unanswered = joined.unanswered;
    // Every head is on `main` already, or none merges with it, or Git answered for none.
    if (members.length === 0) {
      await github.deleteBranch(branch);
      return { step: unanswered.length > 0 ? UNANSWERED : NOTHING_TO_JOIN, unanswered };
    }
    const waiting = [...leftOut, ...unanswered.map(({ request }) => request)];
    head = await github.open({
      branch,
      title: landingTitle(members),
      body: landingBody({ template, members, leftOut: waiting, main }),
    });
  } catch (error) {
    await github.deleteBranch(branch);
    throw error;
  }
  // The landing stands now. When this fails, the next step starts the check.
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
  const { step, unanswered } = await openBatch({ picked, ...rest });
  const others = requests.filter((request) => !picked.includes(request));
  if (step === UNANSWERED && others.length === 0) throw unanswered[0].error;
  for (const { request, error } of unanswered)
    log(headWaitsLine({ number: request.number, cause: error.message }));
  const passedOver = step === UNANSWERED || step === NOTHING_TO_JOIN;
  return passedOver && others.length > 0 ? openLanding({ requests: others, log, ...rest }) : step;
}

/**
 * Takes the one step that `queue`, as just read, needs. Returns the step's name, the landing's number,
 * and the `commit` of `main` that a merge made.
 */
export async function landingStep({
  github,
  queue,
  readMainRed,
  readProofStop,
  template,
  log = () => {},
  now = Date.now,
}) {
  const { requests: asked, landings } = queue;
  const requests = asked.filter(({ awaitsPass }) => !awaitsPass);
  // A red `main` fails the checks of every head on it, so their end says nothing until it is repaired.
  if (requests.length < asked.length && !mainMayBeRed(readMainRed()))
    await settleEarly({ github, early: asked.filter((entry) => entry.awaitsPass), now: now() });
  const [landing, ...later] = landings;
  for (const duplicate of later) await github.close(duplicate);
  if (landing) {
    const taken = await advance({
      github,
      landing,
      requests,
      readMainRed,
      readProofStop,
      now,
      log,
    });
    return { ...taken, landing: landing.number };
  }
  if (requests.length === 0) return { step: asked.length === 0 ? "empty" : "awaits_pass" };
  // A fix for a red `main` merges on its own pass; nothing else can pass until then.
  if (mainMayBeRed(readMainRed())) return { step: "main_red" };
  const isSetAside = ({ awaitsMain }) => awaitsMain !== undefined;
  await settleSetAside({ github, setAside: requests.filter(isSetAside), now: now() });
  const ready = requests.filter((request) => !isSetAside(request));
  if (ready.length === 0) return { step: "awaits_main" };
  return { step: await openLanding({ github, requests: ready, template, now, log }) };
}
