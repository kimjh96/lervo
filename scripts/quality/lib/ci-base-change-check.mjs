import { CI_VERIFICATION_CONTRACT } from "./ci-verification-plan.mjs";

/**
 * The check `main` requires, by name and app. A base change runs Code quality as a reusable
 * workflow, and GitHub names each called job after its caller (`Verify on the new base / ...`), so
 * the required name kept only the old base's result: on #1328 a cancelled failure (pli_574b7c27).
 * The base-change run therefore publishes its verdict under the required name itself.
 */
export const REQUIRED_CHECK = `CI verification (${CI_VERIFICATION_CONTRACT})`;

/** The caller job in `code-quality-base-change.yml` that calls Code quality. */
export const VERIFY_JOB = "Verify on the new base";

/**
 * The conclusion the required check takes from the called verification job's own outcome, which
 * Code quality exposes as its `verification` output: `success` only for `success`, `cancelled` for
 * a cancelled job or a run cancelled before the job reported, otherwise `failure`. A missing outcome
 * never passes.
 */
export function settledConclusion({ verification, verifyResult }) {
  if (verification === "success") return "success";
  if (verification === "cancelled") return "cancelled";
  if (!verification && verifyResult === "cancelled") return "cancelled";
  return "failure";
}

function checkRunBody({ headSha, runUrl, summary }) {
  return {
    name: REQUIRED_CHECK,
    head_sha: headSha,
    details_url: runUrl,
    output: { title: "Verification on the new base", summary },
  };
}

/**
 * Opens the required check as in progress, so a result from the old base stops admitting the merge
 * while the new base is verified. Returns the check run id.
 */
export function holdRequiredCheck({ gh, repository, headSha, runUrl }) {
  const body = {
    ...checkRunBody({
      headSha,
      runUrl,
      summary: "The pull request's base changed; Code quality is verifying it on the new base.",
    }),
    status: "in_progress",
  };
  const created = JSON.parse(
    gh(
      ["api", "--method", "POST", `repos/${repository}/check-runs`, "--input", "-"],
      JSON.stringify(body),
    ),
  );
  return String(created.id);
}

/**
 * Completes the required check with the verification verdict. Without a held check run, such as
 * when holding failed, it creates a completed one instead.
 */
export function settleRequiredCheck({
  gh,
  repository,
  runId,
  checkRunId,
  headSha,
  runUrl,
  verification,
  verifyResult,
}) {
  const conclusion = settledConclusion({ verification, verifyResult });
  const body = {
    ...checkRunBody({
      headSha,
      runUrl,
      summary: `\`${VERIFY_JOB} / ${REQUIRED_CHECK}\` reported ${verification || "nothing"} in run ${runId}; the called workflow ended ${verifyResult || "unknown"}.`,
    }),
    status: "completed",
    conclusion,
  };
  const target = checkRunId
    ? ["--method", "PATCH", `repos/${repository}/check-runs/${checkRunId}`]
    : ["--method", "POST", `repos/${repository}/check-runs`];
  gh(["api", ...target, "--input", "-"], JSON.stringify(body));
  return conclusion;
}
