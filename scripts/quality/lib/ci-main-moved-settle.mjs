// The verification job's step of `ci-main-moved.mjs` (ADR-0786): completes the holds of the head it
// tested with its verdict, or opens them again when it gave none on their `main`. The verdict also
// becomes the head's commit status (ADR-1000).
import {
  MAIN_BRANCH,
  attemptName,
  isRevision,
  rerunInTurnSummary,
  settleDecision,
} from "./ci-main-moved.mjs";
import { retryTransient } from "./ci-github-rest.mjs";
import { settleGate } from "./ci-main-moved-gate.mjs";
import { completeHold, openHold, requiredChecksOf } from "./ci-main-moved-holds.mjs";
import { MAIN_MOVED_WORKFLOW } from "./ci-main-moved-sweep.mjs";

// What `settle` did when no hold of its own kind stays open, and the outcomes that are a verdict.
const VERDICT_ACTIONS = ["none", "untested", "settle"];
const VERDICTS = ["success", "failure"];

// What a hold says once this step opened it again or completed it. A pull request's author reads it.
const SUMMARIES = {
  cancelledOnce:
    "Code quality was cancelled before it gave a verdict, as when a person cancels runs to free runners. This hold stays open and the sweep runs this run again (ADR-0786, ADR-0802).",
  cancelledAgain:
    "Code quality was cancelled before it gave a verdict again, after a rerun for an earlier cancel. A job past its time limit also ends cancelled, so nothing reruns this hold on its own: push or run Code quality again (ADR-0786, ADR-0802).",
  olderBase: ({ mainSha, testedBase }) =>
    `Code quality tested this head on \`main\` at ${testedBase}, which does not contain ${mainSha}, so it runs again (ADR-0786).`,
  noBase: ({ mainSha, verification }) =>
    `This run (${verification}) tested this head on no \`main\`, so not on \`main\` at ${mainSha}. Run Code quality again to verify this head on current \`main\` (ADR-0786).`,
  unreadBase: ({ mainSha, testedBase }) =>
    `Whether \`main\` at ${testedBase} contains ${mainSha} could not be read. Run Code quality again to verify this head on current \`main\` (ADR-0786).`,
  untested: ({ mainSha }) =>
    `Code quality failed before it chose a \`main\` to test this head on, as when the head does not merge cleanly into \`main\`; the run's plan job names the cause. So this hold for \`main\` at ${mainSha} fails: push to this pull request to verify it on current \`main\`, or run Code quality again when the plan failed for a transient reason (ADR-0786).`,
  verified: ({ mainSha, testedBase, verification }) =>
    `Code quality verified this head on \`main\` at ${testedBase}, which contains ${mainSha}: ${verification}.`,
};

/** Asks for a sweep. The holds name their runs, so a failed request only delays it to the next one. */
async function requestSweep(api, repository, log) {
  try {
    await api(`repos/${repository}/actions/workflows/${MAIN_MOVED_WORKFLOW}/dispatches`, {
      method: "POST",
      body: { ref: MAIN_BRANCH },
    });
  } catch (error) {
    log(`::warning::The sweep was not dispatched (${error.message}); the next one covers it`);
  }
}

/**
 * Whether the tested base contains the `main` commit each of `holds` was opened for, by hold id;
 * null when that could not be read.
 */
async function coverage({ api, repository, holds, testedBase, log }) {
  const covered = new Map();
  for (const hold of holds) {
    const mainSha = hold.external_id;
    if (!isRevision(mainSha) || !isRevision(testedBase)) covered.set(hold.id, null);
    else if (mainSha === testedBase) covered.set(hold.id, true);
    else {
      try {
        const { status } = await api(`repos/${repository}/compare/${mainSha}...${testedBase}`);
        covered.set(
          hold.id,
          ["ahead", "identical"].includes(status) ? true : status ? false : null,
        );
      } catch (error) {
        log(`::warning::Could not compare ${mainSha} with the tested base: ${error.message}`);
        covered.set(hold.id, null);
      }
    }
  }
  return covered;
}

/**
 * The verification job's step: settles or reruns for the holds of `headSha`. It never throws. A
 * call that still fails after its retries returns `failed`, and the step then fails the job, so the
 * job's own check run cannot admit the merge on a head whose holds were not read or opened again.
 */
export async function settle({
  api: givenApi,
  repository,
  headSha,
  testedBase,
  verification,
  superseded,
  runId,
  runAttempt = "1",
  runUrl,
  sleep,
  log = console.log,
}) {
  const api = retryTransient(givenApi, { sleep });
  try {
    if (!isRevision(headSha)) throw new Error("ci_main_moved_head_invalid");
    const { checkRuns, holds } = await requiredChecksOf(api, repository, headSha);
    const covered = await coverage({ api, repository, holds, testedBase, log });
    const untested = !isRevision(testedBase);
    const decision = settleDecision({
      holds,
      covered,
      verification,
      superseded,
      untested,
      attempt: attemptName(runId, runAttempt),
    });
    if (decision.action === "cancelled") {
      // No dispatch: whoever cancelled may have wanted the runners free, so the scheduled sweep
      // reruns this run later.
      await openHold(api, repository, {
        headSha,
        mainSha: decision.reopen.external_id,
        runUrl,
        summary: decision.rerun ? SUMMARIES.cancelledOnce : SUMMARIES.cancelledAgain,
        rerunId: decision.rerun ? runId : null,
        cancelled: true,
      });
      log(
        `A run cancelled before its verdict left the holds on ${headSha} open; ${decision.rerun ? "the sweep reruns this run" : "nothing reruns it on its own"}`,
      );
    } else if (decision.action === "gave_way") {
      await openHold(api, repository, {
        headSha,
        mainSha: decision.reopen.external_id,
        runUrl,
        summary: rerunInTurnSummary(decision.reopen.external_id),
        rerunId: runId,
      });
      await requestSweep(api, repository, log);
      log(`This run gave way to a newer main on ${headSha}; the sweep reruns it`);
    } else if (decision.reopen) {
      // A rerun hold names this run, so the sweep reruns it once it ends; an unknown one names
      // none, since a rerun would read the same unreadable base again.
      const mainSha = decision.reopen.external_id;
      const facts = { mainSha, testedBase, verification };
      const unread = untested ? SUMMARIES.noBase : SUMMARIES.unreadBase;
      await openHold(api, repository, {
        headSha,
        mainSha,
        runUrl,
        summary: (decision.action === "rerun" ? SUMMARIES.olderBase : unread)(facts),
        rerunId: decision.action === "rerun" ? runId : null,
      });
    }
    if (decision.action === "rerun") {
      await requestSweep(api, repository, log);
      log(`A hold on ${headSha} is for a newer main than ${testedBase}; the sweep reruns this run`);
    } else if (decision.action === "unknown") {
      log(
        `::warning::A hold on ${headSha} stays open: its main commit or the tested base is unreadable`,
      );
    } else if (decision.action === "untested") {
      for (const hold of decision.holds) {
        await completeHold(api, repository, hold, {
          conclusion: decision.conclusion,
          runUrl,
          summary: SUMMARIES.untested({ mainSha: hold.external_id }),
        });
      }
      log(`Failed ${decision.holds.length} of ${holds.length} holds on ${headSha}: no tested base`);
    } else if (decision.action === "settle") {
      for (const hold of decision.holds) {
        await completeHold(api, repository, hold, {
          conclusion: decision.conclusion,
          runUrl,
          summary: SUMMARIES.verified({ mainSha: hold.external_id, testedBase, verification }),
        });
      }
      log(
        `Settled ${decision.holds.length} of ${holds.length} holds on ${headSha}: ${decision.conclusion}`,
      );
    }
    // The verdict reaches the head's commit status too, which refuses the merge beside any check
    // run (ADR-1000). A cancelled or superseded run gave none. A settled hold makes room for the next
    // held head, and a refused status needs a sweep to write it, so either asks for one.
    if (
      VERDICT_ACTIONS.includes(decision.action) &&
      !superseded &&
      VERDICTS.includes(verification)
    ) {
      const settled = decision.holds ?? [];
      const wrote = await settleGate({
        api,
        repository,
        headSha,
        checkRuns,
        settled,
        verification,
        runUrl,
        log,
      });
      if (settled.length > 0 || !wrote) await requestSweep(api, repository, log);
    }
    return decision.action;
  } catch (error) {
    log(`::error::Holds on ${headSha} were not settled, so this job fails: ${error.message}`);
    return "failed";
  }
}
