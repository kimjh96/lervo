// Whether a run records the functions its tests run (ADR-1183, step 3). Until the choice by proofs
// decides (ADR-1211), only a run of every test on `main` does, so no pull request and no landing waits
// for it.
import { PAGE_SIZE } from "./ci-github-rest.mjs";
import { CODE_QUALITY_WORKFLOW } from "./ci-main-moved-head-runs.mjs";
import { MAIN_BRANCH, MAIN_REF } from "./ci-main-moved.mjs";
import { recordsForProofs } from "./ci-proof-admission.mjs";
import { CI_TEST_JOB } from "./ci-test-shard-jobs.mjs";

/** Why a whole run of `main` records nothing. */
export const PROOF_RECORDING_STOPPED = {
  earlierRun: "ci_proof_recording_stopped",
  unread: "ci_proof_recording_unread",
};

/** How long GitHub may take to answer one call here: every test of the run waits for the answer. */
export const PROOF_RECORDING_CALL_MS = 10_000;

const testsStillRun = ({ name, status }) => CI_TEST_JOB.test(name) && status !== "completed";

/** Whether the run on `ref` with this plan runs every test of `main`. */
const testsAllOfMain = (ref, { coverage, testSelection }) =>
  ref === MAIN_REF && coverage === "full" && testSelection === "full";

/**
 * `{ records, code, detail }` for the run `runId` on `ref`, which plans as `eventName` and runs `plan`.
 * Recording makes the tests slower, so a whole run of `main` stops it while an earlier run there still
 * tests: the runs would otherwise fall further and further behind.
 */
export async function readProofRecording({
  api,
  repository,
  runId,
  ref,
  plan,
  eventName,
  proofs = "",
}) {
  if (!testsAllOfMain(ref, plan)) return { records: recordsForProofs({ proofs, eventName, plan }) };
  try {
    const { workflow_runs: runs } = await api(
      `repos/${repository}/actions/workflows/${CODE_QUALITY_WORKFLOW}/runs?branch=${MAIN_BRANCH}&status=in_progress&per_page=${PAGE_SIZE}`,
    );
    const earlier = runs.filter(
      (run) => run.head_repository?.full_name === repository && run.id < Number(runId),
    );
    for (const { id } of earlier) {
      const { jobs } = await api(
        `repos/${repository}/actions/runs/${id}/jobs?filter=latest&per_page=${PAGE_SIZE}`,
      );
      if (jobs.some(testsStillRun))
        return {
          records: false,
          code: PROOF_RECORDING_STOPPED.earlierRun,
          detail: `run ${id} still tests main`,
        };
    }
    return { records: true };
  } catch (error) {
    return { records: false, code: PROOF_RECORDING_STOPPED.unread, detail: error.message };
  }
}
