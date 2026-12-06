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

  it("passes only on the called verification job's own success", () => {
    const settle = (verification, verifyResult = "success") =>
      settledConclusion({ verification, verifyResult });
    assert.equal(settle("success"), "success");
    // The called workflow's aggregate can fail on a job the required check never covered; only the
    // verification job's own outcome decides.
    assert.equal(settle("success", "failure"), "success");
    assert.equal(settle("failure"), "failure");
    assert.equal(settle("cancelled", "cancelled"), "cancelled");
    assert.equal(settle("", "cancelled"), "cancelled");
    assert.equal(settle("", "failure"), "failure");
    assert.equal(settle("", "success"), "failure");
    assert.equal(settle("skipped"), "failure");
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

  it("completes the held check with the verification verdict and reads nothing", () => {
    const { gh, calls } = recordingGh([]);
    const conclusion = settleRequiredCheck({
      gh,
      repository: "o/r",
      runId: "7",
      checkRunId: "42",
      headSha: HEAD,
      runUrl: RUN_URL,
      verification: "failure",
      verifyResult: "failure",
    });
    assert.equal(conclusion, "failure");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args, [
      "api",
      "--method",
      "PATCH",
      "repos/o/r/check-runs/42",
      "--input",
      "-",
    ]);
    assert.equal(calls[0].body.status, "completed");
    assert.equal(calls[0].body.conclusion, "failure");
    assert.equal(calls[0].body.name, REQUIRED_CHECK);
  });

  it("creates a completed check when none was held", () => {
    const { gh, calls } = recordingGh([]);
    settleRequiredCheck({
      gh,
      repository: "o/r",
      runId: "7",
      checkRunId: "",
      headSha: HEAD,
      runUrl: RUN_URL,
      verification: "success",
      verifyResult: "success",
    });
    assert.deepEqual(calls[0].args, [
      "api",
      "--method",
      "POST",
      "repos/o/r/check-runs",
      "--input",
      "-",
    ]);
    assert.equal(calls[0].body.conclusion, "success");
    assert.equal(calls[0].body.head_sha, HEAD);
  });
});
