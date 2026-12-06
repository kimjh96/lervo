import assert from "node:assert/strict";

import { describe, it } from "vitest";

import {
  REQUIRED_CHECK,
  holdRequiredCheck,
  settleRequiredCheck,
  settledConclusion,
} from "../lib/ci-base-change-check.mjs";

const HEAD = "a".repeat(40);
const RUN_URL = "https://github.com/o/r/actions/runs/7";
const verification = (conclusion, status = "completed") => ({
  name: `Verify on the new base / ${REQUIRED_CHECK}`,
  status,
  conclusion,
});

function recordingGh(responses) {
  const calls = [];
  const gh = (args, input) => {
    calls.push({ args, body: input === undefined ? undefined : JSON.parse(input) });
    return responses.shift() ?? "{}";
  };
  return { gh, calls };
}

describe("base-change required check", () => {
  it("names exactly the check main requires", () => {
    assert.equal(REQUIRED_CHECK, "CI verification (lervo-ci-v1)");
  });

  it("passes only on the called verification job's success", () => {
    assert.equal(settledConclusion([verification("success")]), "success");
    assert.equal(settledConclusion([verification("failure")]), "failure");
    assert.equal(settledConclusion([verification("cancelled")]), "cancelled");
    assert.equal(settledConclusion([verification("skipped")]), "failure");
    assert.equal(settledConclusion([verification(null, "in_progress")]), "failure");
    assert.equal(settledConclusion([]), "failure");
    // Another job's success, or the uncalled name, never stands in for the verification.
    assert.equal(
      settledConclusion([
        { name: REQUIRED_CHECK, status: "completed", conclusion: "success" },
        {
          name: "Verify on the new base / Plan verification",
          status: "completed",
          conclusion: "success",
        },
      ]),
      "failure",
    );
    assert.equal(settledConclusion([verification("success"), verification("success")]), "failure");
  });

  it("holds the required check in progress on the head commit", () => {
    const { gh, calls } = recordingGh([JSON.stringify({ id: 42 })]);
    assert.equal(
      holdRequiredCheck({ gh, repository: "o/r", headSha: HEAD, runUrl: RUN_URL }),
      "42",
    );
    assert.deepEqual(calls[0].args, [
      "api",
      "--method",
      "POST",
      "repos/o/r/check-runs",
      "--input",
      "-",
    ]);
    assert.equal(calls[0].body.name, REQUIRED_CHECK);
    assert.equal(calls[0].body.head_sha, HEAD);
    assert.equal(calls[0].body.status, "in_progress");
    assert.equal(calls[0].body.details_url, RUN_URL);
  });

  it("completes the held check with this attempt's verdict", () => {
    const { gh, calls } = recordingGh([JSON.stringify({ jobs: [verification("failure")] })]);
    const conclusion = settleRequiredCheck({
      gh,
      repository: "o/r",
      runId: "7",
      runAttempt: "2",
      checkRunId: "42",
      headSha: HEAD,
      runUrl: RUN_URL,
    });
    assert.equal(conclusion, "failure");
    assert.deepEqual(calls[0].args, [
      "api",
      "repos/o/r/actions/runs/7/attempts/2/jobs?per_page=100",
    ]);
    assert.deepEqual(calls[1].args, [
      "api",
      "--method",
      "PATCH",
      "repos/o/r/check-runs/42",
      "--input",
      "-",
    ]);
    assert.equal(calls[1].body.status, "completed");
    assert.equal(calls[1].body.conclusion, "failure");
    assert.equal(calls[1].body.name, REQUIRED_CHECK);
  });

  it("creates a completed check when none was held", () => {
    const { gh, calls } = recordingGh([JSON.stringify({ jobs: [verification("success")] })]);
    settleRequiredCheck({
      gh,
      repository: "o/r",
      runId: "7",
      runAttempt: "1",
      checkRunId: "",
      headSha: HEAD,
      runUrl: RUN_URL,
    });
    assert.deepEqual(calls[1].args, [
      "api",
      "--method",
      "POST",
      "repos/o/r/check-runs",
      "--input",
      "-",
    ]);
    assert.equal(calls[1].body.conclusion, "success");
    assert.equal(calls[1].body.head_sha, HEAD);
  });
});
