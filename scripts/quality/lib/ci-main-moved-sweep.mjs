// The sweep of `ci-main-moved.mjs` (ADR-0802): reruns a pull request run that ended while a hold of
// its head was still open. A hold names the run that settles it, so nothing waits for that run to
// end; the sweep looks for ended ones on a schedule, on a dispatch from a verification job that had
// holds, and after every push's holds. It alone starts these reruns, a few at a time (ADR-0971).
import {
  MAIN_BRANCH,
  attemptStartedAt,
  holdRequest,
  isRevision,
  newestOpenHold,
  newestPullRequestRun,
  sweepDecision,
  verificationMayHaveSettled,
} from "./ci-main-moved.mjs";
import { BudgetSpentError, GitHubCallError, allPages } from "./ci-github-rest.mjs";
import {
  CODE_QUALITY_WORKFLOW,
  VERIFYING_WORKFLOWS,
  activeRunBeside,
  headRuns,
} from "./ci-main-moved-head-runs.mjs";
import { owedGate, reconcileGates } from "./ci-main-moved-gate.mjs";
import { giveWay, givesWay } from "./ci-main-moved-give-way.mjs";
import { refuseHolds, requiredChecksOf } from "./ci-main-moved-holds.mjs";
import { notice } from "./ci-main-moved-notices.mjs";
import { isLandingBranch, mergesItself } from "./landing-queue.mjs";

export const MAIN_MOVED_WORKFLOW = "code-quality-main-moved.yml";
// A run whose verification job has started ends within its last job, about 2.5 minutes on
// 2026-12-08. The sweep looks at such a run again for up to 2 minutes instead of leaving it to the
// next sweep; no other run is waited for.
const SWEEP_GRACE_ROUNDS = 6;
const SWEEP_GRACE_MS = 20_000;
/**
 * How many held heads verify again at once (ADR-0971). A full run asks for about ten of the
 * account's 20 runners, and on 2026-12-25 up to 12 reruns stood in the queue together.
 */
const HELD_RERUN_LIMIT = 2;

/** What the sweep and `hold` read of a listed pull request. */
export function openPullRequest({ number, head, draft }) {
  return { number, head: head?.sha, ref: head?.ref, draft: draft === true };
}

const defaultSleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The run a hold names, or null when it is gone or is not a Code quality pull request run. */
async function namedRun(api, repository, headSha, request) {
  if (request.legacy) {
    // A hold opened before holds named their run: the run `hold` would have chosen.
    return newestPullRequestRun(
      await headRuns(api, repository, CODE_QUALITY_WORKFLOW, headSha),
      headSha,
    );
  }
  if (!request.runId) return null;
  let run;
  try {
    run = await api(`repos/${repository}/actions/runs/${request.runId}`);
  } catch (error) {
    if (error instanceof GitHubCallError && error.status === 404) return null;
    throw error;
  }
  // A base-change run calls Code quality, whose settle step then names the caller's run.
  const workflow = String(run.path ?? "")
    .split("/")
    .pop();
  return VERIFYING_WORKFLOWS.includes(workflow) && run.event === "pull_request" ? run : null;
}

/** Which attempt a run is on; 1 until something reran it. */
function attemptOf(run) {
  return run.run_attempt ?? 1;
}

/**
 * What one head needs, with nothing written. `finishing` marks a running run whose verification job
 * has started, and `verifyingAgain` a run past its first attempt that has not ended. A head to
 * rerun carries its `run` and its `holds`. A held head that passed before is `awaits_landing`: its
 * hold stays open, and no run starts, until a landing takes it to `main` (ADR-1047). A running run a
 * newer `main` made stale has the decision `gives_way` and carries its `run` and the `hold` it gives
 * way to (ADR-0997).
 */
async function headNeed({ api, repository, headSha, ref, draft, holds, passed, log }) {
  const newest = newestOpenHold(holds);
  const run = newest ? await namedRun(api, repository, headSha, holdRequest(newest)) : null;
  const decision = sweepDecision({ holds, run, headSha });
  if (decision === "running") {
    const { jobs, total_count: totalCount } = await api(
      `repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`,
    );
    const finishing = verificationMayHaveSettled(run, jobs, totalCount);
    if (
      !finishing &&
      (await givesWay({ api, repository, run, jobs: jobs ?? [], hold: newest, passed }))
    )
      return { decision: "gives_way", run, hold: newest };
    return { decision, finishing, verifyingAgain: attemptOf(run) > 1 };
  }
  if (decision === "stays") log(notice("holdStays", { head: headSha }));
  if (decision === "no_run") log(notice("runMissing", { head: headSha }));
  if (decision !== "rerun") return { decision };
  // GitHub merges no draft, so its hold waits, costing nothing, until the draft is ready.
  if (draft) return { decision: "draft" };
  // One landing verifies every passed head that waits; a rerun of each would grow with their number.
  if (passed && !mergesItself(ref)) return { decision: "awaits_landing" };
  return { decision, run, holds };
}

/** What one head needs, and the `gate` its commit status owes its check runs (ADR-1000). */
async function readHead({ api, repository, headSha, ref, draft, log }) {
  const { checkRuns, holds, passed } = await requiredChecksOf(api, repository, headSha);
  const need = await headNeed({ api, repository, headSha, ref, draft, holds, passed, log });
  return { ...need, gate: owedGate(checkRuns) };
}

/** Reruns the ended `run` of a held head; returns the head's outcome. */
async function rerunHead({ api, repository, headSha, run, holds, log }) {
  // The other verifying run settles the holds or opens them again; a rerun here would verify it twice.
  const active = await activeRunBeside(api, repository, headSha, run.id);
  if (active) {
    log(`${headSha}: run ${run.id} ended with a hold open, but run ${active.id} verifies the head`);
    return "running";
  }
  try {
    await api(`repos/${repository}/actions/runs/${run.id}/rerun`, { method: "POST" });
    log(`${headSha}: run ${run.id} ended with a hold open; reran it`);
    return "rerun";
  } catch (error) {
    if (error instanceof BudgetSpentError) throw error;
    // A rerun someone else started is refused too; that run settles the holds when it ends.
    const again = await api(`repos/${repository}/actions/runs/${run.id}`);
    if (again.status !== "completed") return "running";
    await refuseHolds(api, repository, holds, error.message);
    log(notice("rerunRefused", { runId: run.id, cause: error.message }));
    return "refused";
  }
}

/** What `act` returns for a pull request, or `failed` with a warning; a spent budget still ends the sweep. */
async function orError(number, log, failed, act) {
  try {
    return await act();
  } catch (error) {
    if (error instanceof BudgetSpentError) throw error;
    log(notice("headUnswept", { number, cause: error.message }));
    return failed;
  }
}

/**
 * Reruns the heads in `waiting` while fewer than `HELD_RERUN_LIMIT` held heads verify again. A
 * landing goes first, since several pull requests wait for it (ADR-1047). After it comes the head
 * whose last attempt started longest ago, so a head just rerun goes behind every other one and each
 * gets its turn. Each head is read again right before its rerun: the sweep may
 * have waited since the first reading, and rerunning a head a push replaced verifies a commit
 * nobody merges (#1564). The rest keep their open holds, which cost no runner, for a later sweep; every push
 * to `main` until then costs them one rerun together.
 */
async function rerunWithinLimit({ api, repository, waiting, verifyingAgain, outcomes, log }) {
  let room = HELD_RERUN_LIMIT - verifyingAgain;
  const inTurn = waiting.toSorted(
    (left, right) =>
      Number(isLandingBranch(right.ref)) - Number(isLandingBranch(left.ref)) ||
      attemptStartedAt(left.run) - attemptStartedAt(right.run),
  );
  for (const { number, head: headSha, ref, draft } of inTurn) {
    if (room <= 0) {
      outcomes.set(number, "waits");
      continue;
    }
    const result = await orError(number, log, { decision: "error" }, async () => {
      const now = await readHead({ api, repository, headSha, ref, draft, log });
      if (now.decision !== "rerun") return now;
      const { run, holds } = now;
      return { decision: await rerunHead({ api, repository, headSha, run, holds, log }) };
    });
    outcomes.set(number, result.decision);
    if (result.decision === "rerun" || result.verifyingAgain) room -= 1;
  }
}

/**
 * Reads every open pull request head, then reruns the run its newest open hold names once that run
 * ended with the hold open, `HELD_RERUN_LIMIT` at once. `pullRequests` is the open list `hold`
 * already read; otherwise it is read here. A head whose calls fail is reported as `error` and the
 * others go on. A run in its last job is looked at again a few times, so a hold opened as that job
 * read the holds needs no other sweep. A run a newer `main` made stale is cancelled as it is read.
 * Before the reruns, each held head's commit status is brought in line with its holds (ADR-1000).
 */
export async function sweep({
  api,
  repository,
  pullRequests,
  sleep = defaultSleep,
  log = console.log,
}) {
  const heads = (
    pullRequests ??
    (await allPages(api, `repos/${repository}/pulls?state=open&base=${MAIN_BRANCH}`)).map(
      openPullRequest,
    )
  ).filter((pullRequest) => isRevision(pullRequest.head));
  const read = new Map();
  let pending = heads;
  for (let round = 0; pending.length > 0; round += 1) {
    if (round > 0) await sleep(SWEEP_GRACE_MS);
    for (const { number, head: headSha, ref, draft } of pending) {
      const result = await orError(number, log, { decision: "error" }, async () => {
        const found = await readHead({ api, repository, headSha, ref, draft, log });
        if (found.decision !== "gives_way") return found;
        const { run, hold, gate } = found;
        return { decision: await giveWay({ api, repository, headSha, run, hold, log }), gate };
      });
      read.set(number, result);
    }
    pending =
      round < SWEEP_GRACE_ROUNDS ? pending.filter(({ number }) => read.get(number).finishing) : [];
  }
  const unwritten = await reconcileGates({
    api,
    repository,
    heads: heads.map((pullRequest) => ({ ...pullRequest, ...read.get(pullRequest.number) })),
    log,
  });
  const outcomes = new Map([...read].map(([number, { decision }]) => [number, decision]));
  await rerunWithinLimit({
    api,
    repository,
    waiting: heads
      .map((pullRequest) => ({ ...pullRequest, ...read.get(pullRequest.number) }))
      .filter(({ decision }) => decision === "rerun"),
    verifyingAgain: [...read.values()].filter(({ verifyingAgain }) => verifyingAgain).length,
    outcomes,
    log,
  });
  for (const { number, outcome } of unwritten) outcomes.set(number, outcome);
  const swept = [...outcomes].map(([number, outcome]) => ({ number, outcome }));
  const acted = swept.filter(({ outcome }) => outcome !== "settled");
  log(
    `Swept ${swept.length} open heads: ${acted.map(({ number, outcome }) => `#${number} ${outcome}`).join(", ") || "no open hold"}`,
  );
  return swept;
}
