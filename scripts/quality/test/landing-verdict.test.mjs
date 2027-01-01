import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { REQUIRED_CHECK } from "../lib/ci-main-moved.mjs";
import {
  CANCELLED_RUN,
  CHECK_STATE,
  PASSED_RUN,
  RUN_ATTEMPTS_LIMIT,
  SILENCE_LIMIT_HOURS,
  landingVerdict,
} from "../lib/landing-verdict.mjs";

const HOUR = 3_600_000;
const start = Date.parse("2026-12-28T00:00:00Z");
const at = (hours) => new Date(start + hours * HOUR).toISOString();
const secrets = (state, hours = 0) => ({ name: "GitGuardian", state, at: at(hours) });
const quality = (state, hours = 0) => ({ name: REQUIRED_CHECK, state, at: at(hours) });
const run = (conclusion, extra = {}) => ({
  id: 1,
  status: "completed",
  conclusion,
  run_attempt: 1,
  updated_at: at(0),
  html_url: "run/1",
  ...extra,
});
const cancelled = (extra) => run(CANCELLED_RUN, { jobFailed: false, ...extra });
const verdict = ({ hours = 0, ...input }) =>
  landingVerdict({ run: null, checks: [], openedAt: at(0), now: start + hours * HOUR, ...input });
const { passed, failed, pending, stopped } = CHECK_STATE;
const late = SILENCE_LIMIT_HOURS;

describe("when the checks of a landing have ended (ADR-1047)", () => {
  const running = (extra) => run(null, { status: "in_progress", ...extra });

  it("waits for a run that can still pass, however long it takes", () => {
    const checks = [secrets(pending), quality(stopped)];
    assert.equal(verdict({ run: running(), checks, hours: late * 3 }).state, "verifying");
  });

  it("ends while the run goes on once nothing can make it pass", () => {
    const reasonOf = (input) => verdict({ checks: [], ...input }).reason;
    assert.equal(reasonOf({ run: running({ jobFailed: true }) }), "checksFailed");
    assert.equal(reasonOf({ run: running(), checks: [secrets(failed)] }), "requiredCheckFailed");
    const timedOut = { timedOutJob: "ADE conversation" };
    for (const run of [running(timedOut), cancelled(timedOut)])
      assert.deepEqual(verdict({ run, checks: [quality(failed)] }), {
        state: "ended",
        reason: "jobTimedOut",
        values: { job: "ADE conversation", runUrl: "run/1", runId: 1 },
      });
  });

  it("runs the check again, and blames no head, when a passed one could not report its verdict", () => {
    for (const checks of [[], [secrets(passed)]])
      assert.equal(verdict({ run: run(PASSED_RUN), checks }).state, "stopped");
  });

  it("ends on any required check that failed, and names one that is not Code quality", () => {
    const other = {
      state: "ended",
      reason: "requiredCheckFailed",
      values: { name: "GitGuardian" },
    };
    assert.deepEqual(
      verdict({ run: run("success"), checks: [quality(passed), secrets(failed)] }),
      other,
    );
    assert.deepEqual(verdict({ checks: [secrets(failed)] }), other);
    assert.deepEqual(verdict({ run: run("failure"), checks: [quality(failed), secrets(passed)] }), {
      state: "ended",
      reason: "checksFailed",
      values: { runUrl: "run/1", runId: 1 },
    });
  });

  it("ends on a run that failed before it gave any check", () => {
    const startup = run("startup_failure");
    assert.equal(verdict({ run: startup, checks: [secrets(passed)] }).reason, "checksFailed");
    // A job `main` does not require failed, and the required check passed.
    const optional = { run: run("failure"), checks: [quality(passed), secrets(passed)] };
    assert.equal(verdict(optional).state, "verifying");
  });

  it("starts a run again that ended without a verdict, up to the limit", () => {
    // A cancelled run leaves the required check failed; the other two are states GitHub allows.
    for (const own of [[quality(failed)], [quality(stopped)], []]) {
      const checks = [secrets(passed), ...own];
      assert.equal(verdict({ run: cancelled(), checks }).state, "stopped");
      const last = cancelled({ run_attempt: RUN_ATTEMPTS_LIMIT });
      assert.equal(verdict({ run: last, checks }).reason, "checksStopped");
    }
  });

  it("ends on a cancelled run only when a job of its own had failed", () => {
    const run = cancelled({ jobFailed: true });
    for (const own of [[quality(failed)], [quality(failed), quality(pending)], []])
      assert.equal(verdict({ run, checks: [secrets(passed), ...own] }).reason, "checksFailed");
    // The required check passed, so the job that failed is not one `main` needs.
    assert.equal(verdict({ run, checks: [quality(passed)] }).state, "verifying");
    const leaked = [quality(failed), secrets(failed)];
    assert.equal(verdict({ run: cancelled(), checks: leaked }).reason, "requiredCheckFailed");
  });

  it("says what follows when GitHub does not start the run again", () => {
    const input = { run: cancelled(), checks: [quality(failed)] };
    assert.equal(verdict(input).refused.state, "verifying");
    assert.equal(verdict({ ...input, hours: late }).refused.reason, "checksSilent");
  });

  it("leaves a held run to the sweep, and ends a landing on which nothing moved", () => {
    const held = [quality(failed), quality(pending, 5), secrets(passed)];
    // Reruns for a hold do not use up the attempts while the hold is open.
    for (const run_attempt of [1, RUN_ATTEMPTS_LIMIT + 1])
      assert.equal(
        verdict({ run: cancelled({ run_attempt }), checks: held, hours: 5 }).state,
        "verifying",
      );
    for (const input of [
      { run: cancelled(), checks: held, hours: 5 + late },
      { run: run("success"), checks: [quality(passed)], hours: late },
      { checks: [], hours: late },
    ]) {
      assert.equal(verdict({ ...input, hours: input.hours - 0.01 }).state, "verifying");
      assert.equal(verdict(input).reason, "checksSilent");
    }
  });
});
