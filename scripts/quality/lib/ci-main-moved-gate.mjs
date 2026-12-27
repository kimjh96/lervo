// The commit status that keeps a held head from merging (ADR-1000). A hold is a check run, and
// GitHub counts only the newest check run of a name in the newest suite of a workflow on the commit:
// once that workflow runs there again, as a new run or as a rerun, an open hold no longer refuses the
// merge. A commit status belongs to no suite. GitHub requires a status and a check run of the same
// name to pass together, so a `pending` status refuses the merge until something here writes another
// state.
//
// The holds stay the record. The status follows them, so a head no hold ever named has none.
import { BudgetSpentError, GitHubCallError, PAGE_SIZE, retryTransient } from "./ci-github-rest.mjs";
import { CODE_QUALITY_WORKFLOW } from "./ci-main-moved-head-runs.mjs";
import { requiredChecksOf } from "./ci-main-moved-holds.mjs";
import { notice } from "./ci-main-moved-notices.mjs";
import { MAIN_MOVED_HOLD_TITLE, REQUIRED_CHECK, isRevision } from "./ci-main-moved.mjs";
import { openPullRequestNodes } from "./ci-open-pull-requests.mjs";

/**
 * The title of the hold `code-quality-base-change.yml` opens on the head. Only that run completes
 * its hold: no sweep reruns it, so the hold's own summary says how to go on when the run ended
 * without that, and the status repeats that summary.
 */
export const BASE_CHANGE_HOLD_TITLE = "Verification on the new base";
const HOLD_TITLES = [MAIN_MOVED_HOLD_TITLE, BASE_CHANGE_HOLD_TITLE];
// Each stays within `STATUS_DESCRIPTION_LIMIT` of `ci-github-rest.mjs`.
const DESCRIPTIONS = {
  pending: "A hold is open: Code quality has to verify this head on the current main.",
  success: "Code quality verified this head, and no hold is open.",
  failure: "Code quality did not pass on this head after a hold. Push, or run it again.",
};
/** What the status of a commit a dispatched run verified says, whether it passed or not. */
const dispatchedDescription = ({ runId, verification }) =>
  `Code quality run ${runId}: ${verification}`;
const STATUS_FIELDS = `commits(last: 1) { nodes { commit { oid status { context(name: ${JSON.stringify(REQUIRED_CHECK)}) { state } } } } }`;

const isHold = (run) => HOLD_TITLES.includes(run.output?.title);
const isOpen = (run) => run.status !== "completed";

/**
 * The state, link and any own description the status of a head with `checkRuns` of the required name should have, or
 * null when no hold ever named the head, or when its newest check run still goes on and so refuses
 * the merge itself.
 *
 * The verdict is the one given last, not the one of the run that started last: a run a base change
 * cancelled gives way with a pass, and its verification job can start after the hold (ADR-1033). A
 * hold is completed with the verdict of its run, so it decides a tie.
 */
export function owedGate(checkRuns) {
  const holds = checkRuns.filter(isHold);
  if (holds.length === 0) return null;
  const open = holds.find(isOpen);
  if (open)
    return {
      state: "pending",
      url: open.details_url,
      ...(open.output.title === BASE_CHANGE_HOLD_TITLE ? { description: open.output.summary } : {}),
    };
  const newest = checkRuns.toSorted(
    (left, right) =>
      Date.parse(right.started_at) - Date.parse(left.started_at) || right.id - left.id,
  )[0];
  if (isOpen(newest)) return null;
  const last = checkRuns
    .filter((run) => !isOpen(run))
    .toSorted(
      (left, right) =>
        Date.parse(right.completed_at) - Date.parse(left.completed_at) ||
        Number(isHold(right)) - Number(isHold(left)) ||
        right.id - left.id,
    )[0];
  return {
    state: last.conclusion === "success" ? "success" : "failure",
    url: last.details_url,
  };
}

/** Writes the status of `headSha`. */
async function writeGate(api, repository, headSha, { state, url, description }) {
  await api(`repos/${repository}/statuses/${headSha}`, {
    method: "POST",
    body: {
      state,
      context: REQUIRED_CHECK,
      description: description ?? DESCRIPTIONS[state],
      ...(url ? { target_url: url } : {}),
    },
  });
}

/** Refuses the merge of `headSha` for the hold just opened on it. */
export async function closeGate(api, repository, headSha, runUrl) {
  await writeGate(api, repository, headSha, { state: "pending", url: runUrl });
}

/**
 * Closes the gate again when a hold was opened while `success` was being written. A hold is opened
 * before its `pending` is written, so either this reads the hold or that `pending` comes later.
 */
async function recheckGate(api, repository, headSha) {
  const { checkRuns } = await requiredChecksOf(api, repository, headSha);
  const owed = owedGate(checkRuns);
  if (owed?.state !== "pending") return false;
  await writeGate(api, repository, headSha, owed);
  return true;
}

/**
 * Writes the verdict of the verification job that just completed `settled`, the holds it answered
 * for. `checkRuns` are the ones that job read before. It writes nothing for a head no hold named,
 * nor beside a hold it did not complete, as a base change's own, whose workflow asks for a sweep.
 *
 * Returns false when GitHub refused the status, as it does when a run older than ADR-1000 is run
 * again without the permission. The status then still refuses the merge, and a sweep writes it. A
 * recheck that fails throws: `success` is written by then, and the job has to refuse the merge.
 */
export async function settleGate({
  api,
  repository,
  headSha,
  checkRuns,
  settled,
  verification,
  runUrl,
  log,
}) {
  const holds = checkRuns.filter(isHold);
  if (holds.length === 0 || holds.some((hold) => isOpen(hold) && !settled.includes(hold)))
    return true;
  const state = verification === "success" ? "success" : "failure";
  try {
    await writeGate(api, repository, headSha, { state, url: runUrl });
  } catch (error) {
    if (!(error instanceof GitHubCallError)) throw error;
    log(notice("statusUnwritten", { subject: headSha, cause: error.message }));
    return false;
  }
  if (state === "success" && (await recheckGate(api, repository, headSha)))
    log(`${headSha}: a hold opened as its verdict was written; its status is pending again`);
  return true;
}

/** The newest dispatched run of `headSha` after `runId`, whose verdict replaces that run's, or null. */
async function newerDispatchedRun(api, repository, headSha, runId) {
  const { workflow_runs: runs } = await api(
    `repos/${repository}/actions/workflows/${CODE_QUALITY_WORKFLOW}/runs?event=workflow_dispatch&head_sha=${headSha}&per_page=${PAGE_SIZE}`,
  );
  return runs.find(({ id }) => id > Number(runId)) ?? null;
}

/**
 * Writes the verdict of a dispatched run on the commit it verified, which may be the head of a pull
 * request. A run that a newer one of the commit replaced leaves the status to that one (ADR-1033).
 * A pass does not answer for an open hold, so the status is `pending` beside one, whether it was
 * open before the write or opened during it.
 *
 * Returns false when a call failed for good. The job's own check run refuses no merge, so the holds
 * are read before `success` is written too: an unreadable list then leaves the status as it was.
 */
export async function reportVerdict({
  api: givenApi,
  repository,
  headSha,
  verification,
  runId,
  runUrl,
  sleep,
  log = console.log,
}) {
  const api = retryTransient(givenApi, { sleep });
  const state = verification === "success" ? "success" : "failure";
  const held = async () => state === "success" && (await recheckGate(api, repository, headSha));
  try {
    if (!isRevision(headSha)) throw new Error("ci_revision_invalid");
    const newer = await newerDispatchedRun(api, repository, headSha, runId);
    if (newer) {
      log(
        `${headSha}: status left to run ${newer.id}, which verifies the commit after run ${runId}`,
      );
      return true;
    }
    let pending = await held();
    if (!pending) {
      const description = dispatchedDescription({ runId, verification });
      await writeGate(api, repository, headSha, { state, url: runUrl, description });
      pending = await held();
    }
    log(`${headSha}: status ${pending ? "pending, since a hold is open" : state}`);
    return true;
  } catch (error) {
    log(notice("verdictUnreported", { head: headSha, cause: error.message }));
    return false;
  }
}

/** Each open head's status of the required name, or null for a head that has none. */
async function gateStates(api, repository) {
  const nodes = await openPullRequestNodes(api, repository, {
    fields: STATUS_FIELDS,
    code: "ci_main_moved_gates_unread",
  });
  const states = new Map();
  for (const node of nodes) {
    const { oid, status } = node.commits.nodes[0].commit;
    states.set(oid, status?.context?.state?.toLowerCase() ?? null);
  }
  return states;
}

/**
 * Brings the status of each head in line with the `gate` it owes, writing only where they differ.
 * `heads` carry their pull request's `number`. Returns the ones it could not bring in line, each
 * with the outcome `error`. A head missing from the list moved since it was read.
 */
export async function reconcileGates({ api, repository, heads, log }) {
  const owing = heads.filter(({ gate }) => gate);
  if (owing.length === 0) return [];
  let states;
  try {
    states = await gateStates(api, repository);
  } catch (error) {
    if (error instanceof BudgetSpentError) throw error;
    log(notice("statusesUnread", { cause: error.message }));
    return [{ number: "every", outcome: "error" }];
  }
  const failed = [];
  for (const { number, head: headSha, gate } of owing) {
    const now = states.get(headSha);
    // A verified head without a status needs none: its check run admits it.
    if (now === undefined || now === gate.state || (now === null && gate.state === "success"))
      continue;
    try {
      await writeGate(api, repository, headSha, gate);
      const closed = gate.state === "success" && (await recheckGate(api, repository, headSha));
      log(`#${number}: status ${now ?? "none"} -> ${closed ? "pending" : gate.state}`);
    } catch (error) {
      if (error instanceof BudgetSpentError) throw error;
      log(notice("statusUnwritten", { subject: `#${number}`, cause: error.message }));
      failed.push({ number, outcome: "error" });
    }
  }
  return failed;
}
