import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { MAXIMUM_TIMES, refusalOf } from "../lib/repeat-tests-contract.mjs";
import { repeat } from "../lib/repeat-tests-loop.mjs";
import {
  describeResult,
  exitCodeOf,
  groupFailures,
  readRepetition,
} from "../lib/repeat-tests-result.mjs";

const test = (fullName, status, ...failureMessages) => ({ fullName, status, failureMessages });
const report = (...assertionResults) => ({
  testResults: [{ name: "a.test.ts", status: "passed", message: "", assertionResults }],
});
const ended = (exitCode, given, tail = "") => ({ exitCode, report: given, tail, seconds: 3 });
const passed = ended(0, report(test("keeps", "passed")));
const failed = ended(1, report(test("keeps", "passed"), test("breaks", "failed", "expected 1")));

describe("the result of repeated tests (ADR-1142)", () => {
  it("reads a repetition's failures by test name and message", () => {
    assert.equal(readRepetition(passed).outcome, "passed");
    assert.deepEqual(readRepetition(failed), {
      outcome: "failed",
      seconds: 3,
      tests: 2,
      failures: [{ file: "a.test.ts", test: "breaks", message: "expected 1" }],
    });
  });

  it("never passes a repetition that proves nothing", () => {
    // A name that matches no file, a file whose import fails, a crash without a report, and an
    // unhandled error beside passing tests.
    const empty = readRepetition(ended(0, report(test("later", "skipped"))));
    assert.equal(empty.outcome, "failed");
    assert.match(empty.failures[0].message, /No test ran/u);
    const suite = {
      name: "b.test.ts",
      status: "failed",
      message: "cannot import",
      assertionResults: [],
    };
    assert.deepEqual(readRepetition(ended(1, { testResults: [suite] })).failures, [
      { file: "b.test.ts", test: null, message: "cannot import" },
    ]);
    assert.match(readRepetition(ended(null, null, "killed")).failures[0].message, /killed/u);
    assert.equal(
      readRepetition(ended(1, report(test("keeps", "passed")), "Unhandled")).outcome,
      "failed",
    );
  });

  it("names each failure once with the repetitions it came in", async () => {
    const outcomes = [passed, failed, passed, failed];
    const result = await repeat({
      times: 4,
      limitMs: 100,
      now: () => 0,
      runOnce: async (number) => outcomes[number - 1],
    });
    assert.deepEqual(
      groupFailures(result.repetitions).map(({ repetitions }) => repetitions),
      [[2, 4]],
    );
    const text = describeResult({ base: "abc", asked: 4, ...result });
    assert.match(text, /4 asked, 4 ran: 2 passed, 2 failed\. On abc/u);
    assert.match(text, /Failed in 2 of 4 \(2, 4\): a\.test\.ts > breaks\nexpected 1/u);
    assert.equal(exitCodeOf({ asked: 4, ...result }), 1);
  });

  it("counts what the time limit cut off as not run", async () => {
    let clock = 0;
    const limits = [];
    const result = await repeat({
      times: 5,
      limitMs: 100,
      now: () => clock,
      runOnce: async (number, limitMs) => {
        limits.push(limitMs);
        clock += 40;
        return number === 3 ? { late: true } : passed;
      },
    });
    assert.deepEqual(limits, [100, 60, 20]);
    assert.equal(result.repetitions.length, 2);
    assert.match(
      describeResult({ base: "abc", asked: 5, ...result }),
      /5 asked, 2 ran: 2 passed, 0 failed; 3 did not run \(time_limit\)/u,
    );
    assert.equal(exitCodeOf({ asked: 5, ...result }), 2);
    assert.equal(exitCodeOf({ asked: 2, ...result }), 0);
  });

  it("refuses what the job could not run", () => {
    const file = "packages/core/test/a.test.ts";
    assert.equal(refusalOf({ files: [file, "scripts/quality/test/b.test.mjs"], times: 1 }), null);
    assert.match(refusalOf({ files: [], times: 1 }), /^no_test_file/u);
    for (const wrong of [
      "packages/core/src/a.ts",
      "--config=x.test.ts",
      "apps/../../x.test.ts",
      "/tmp/a.test.ts",
    ])
      assert.match(refusalOf({ files: [wrong], times: 1 }), /^not_a_test_file/u);
    for (const times of [0, 1.5, Number.NaN, MAXIMUM_TIMES + 1])
      assert.match(refusalOf({ files: [file], times }), /^times_out_of_range/u);
  });
});
