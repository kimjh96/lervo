import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { REQUIRED_CHECK } from "../lib/ci-main-moved.mjs";
import {
  CHECK_STATE,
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
  status: "completed",
  conclusion,
  run_attempt: 1,
  updated_at: at(0),
  html_url: "run/1",
  ...extra,
});
const verdict = ({ hours = 0, ...input }) =>
  landingVerdict({ run: null, checks: [], openedAt: at(0), now: start + hours * HOUR, ...input });
const { passed, failed, pending, stopped } = CHECK_STATE;
const late = SILENCE_LIMIT_HOURS;

describe("when the checks of a landing have ended (ADR-1047)", () => {
  it("waits for a run that goes on, however long it takes", () => {
    const running = run(null, { status: "in_progress" });
    const checks = [secrets(failed), quality(stopped)];
    assert.equal(verdict({ run: running, checks, hours: late * 3 }).state, "verifying");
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
      values: { runUrl: "run/1" },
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
    for (const checks of [[secrets(passed)], [secrets(passed), quality(stopped)]]) {
      assert.equal(verdict({ run: run("cancelled"), checks }).state, "stopped");
      const last = run("cancelled", { run_attempt: RUN_ATTEMPTS_LIMIT });
      assert.equal(verdict({ run: last, checks }).reason, "checksStopped");
    }
  });

  it("says what follows when GitHub does not start the run again", () => {
    const input = { run: run("cancelled"), checks: [quality(stopped)] };
    assert.equal(verdict(input).refused.state, "verifying");
    assert.equal(verdict({ ...input, hours: late }).refused.reason, "checksSilent");
  });

  it("leaves a held run to the sweep, and ends a landing on which nothing moved", () => {
    const held = [quality(stopped), quality(pending, 5), secrets(passed)];
    assert.equal(verdict({ run: run("cancelled"), checks: held, hours: 5 }).state, "verifying");
    for (const input of [
      { run: run("cancelled"), checks: held, hours: 5 + late },
      { run: run("success"), checks: [quality(passed)], hours: late },
      { checks: [], hours: late },
    ]) {
      assert.equal(verdict({ ...input, hours: input.hours - 0.01 }).state, "verifying");
      assert.equal(verdict(input).reason, "checksSilent");
    }
  });
});
