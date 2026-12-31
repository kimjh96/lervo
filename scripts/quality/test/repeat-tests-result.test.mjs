import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { MAXIMUM_TIMES, refusalOf } from "../lib/repeat-tests-contract.mjs";
import { repeat } from "../lib/repeat-tests-loop.mjs";
import {
  describeResult,
  exitCodeOf,
  groupReasons,
  readRepetition,
} from "../lib/repeat-tests-result.mjs";

const test = (fullName, status, ...failureMessages) => ({ fullName, status, failureMessages });
const report = (...assertionResults) => ({
  testResults: [{ name: "/job/a.test.ts", status: "passed", message: "", assertionResults }],
});
const ended = (exitCode, given, tail = "") => ({
  files: ["a.test.ts"],
  exitCode,
  report: given,
  tail,
  seconds: 3,
});
const passed = ended(0, report(test("keeps", "passed")));
const failed = ended(1, report(test("keeps", "passed"), test("breaks", "failed", "expected 1")));

describe("the result of repeated tests (ADR-1142)", () => {
  it("reads a repetition's failures by test name and message", () => {
    assert.equal(readRepetition(passed).outcome, "passed");
    assert.deepEqual(readRepetition(failed), {
      outcome: "failed",
      seconds: 3,
      tests: 2,
      reasons: [{ file: "/job/a.test.ts", test: "breaks", message: "expected 1" }],
    });
  });

  it("never passes a repetition that proves nothing", () => {
    const reads = (...given) => readRepetition(ended(...given));
    const suite = { name: "/job/b.test.ts", status: "failed", message: "cannot import" };
    const unread = reads(1, { testResults: [{ ...suite, assertionResults: [] }] });
    assert.deepEqual(
      [unread.outcome, unread.reasons],
      ["failed", [{ file: "/job/b.test.ts", test: null, message: "cannot import" }]],
    );
    // An unhandled error beside passing tests.
    assert.equal(reads(1, report(test("keeps", "passed")), "Unhandled").outcome, "failed");
    // Only skipped tests, a name that matches no file, and a crash without a report.
    for (const given of [
      [0, report(test("later", "skipped"))],
      [1, { testResults: [] }, "No test files found"],
      [null, null, "killed"],
    ]) {
      const { outcome, reasons } = reads(...given);
      assert.deepEqual([outcome, reasons[0].file], ["unproven", "a.test.ts"]);
      assert.ok(reasons[0].message.includes(given[2] ?? "No test of this file ran"));
    }
  });

  it("does not pass when one of several files ran no test, and names it", async () => {
    const files = ["a.test.ts", "live.test.ts", "absent.test.ts"];
    const live = {
      name: "/job/live.test.ts",
      status: "passed",
      message: "",
      assertionResults: [test("needs a login", "skipped")],
    };
    const { testResults } = report(test("keeps", "passed"));
    const runOnce = async () => ended(0, { testResults: [...testResults, live] });
    const result = await repeat({ files, times: 1, limitMs: 100, now: () => 0, runOnce });
    const text = describeResult({ base: "abc", system: "macOS", asked: 1, ...result });
    assert.match(text, /1 asked, 1 ran on macOS: 0 passed, 0 failed, 1 proved nothing/u);
    assert.match(text, /Did not run in 1 of 1 \(1\): live\.test\.ts/u);
    assert.match(text, /Did not run in 1 of 1 \(1\): absent\.test\.ts/u);
    assert.equal(exitCodeOf({ asked: 1, ...result }), 2);
  });

  it("names each failure once with the repetitions it came in", async () => {
    const outcomes = [passed, failed, passed, failed];
    const result = await repeat({
      files: ["a.test.ts"],
      times: 4,
      limitMs: 100,
      now: () => 0,
      runOnce: async (number) => outcomes[number - 1],
    });
    assert.deepEqual(
      groupReasons(result.repetitions).map(({ repetitions }) => repetitions),
      [[2, 4]],
    );
    const text = describeResult({ base: "abc", system: "Linux", asked: 4, ...result });
    assert.match(text, /4 asked, 4 ran on Linux: 2 passed, 2 failed\. Commit abc/u);
    assert.match(text, /Failed in 2 of 4 \(2, 4\): \/job\/a\.test\.ts > breaks\nexpected 1/u);
    assert.equal(exitCodeOf({ asked: 4, ...result }), 1);
  });

  it("counts what the time limit cut off as not run", async () => {
    let clock = 0;
    const limits = [];
    const result = await repeat({
      files: ["a.test.ts"],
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
      describeResult({ base: "abc", system: "macOS", asked: 5, ...result }),
      /5 asked, 2 ran on macOS: 2 passed, 0 failed; 3 did not run \(time_limit\)/u,
    );
    assert.equal(exitCodeOf({ asked: 5, ...result }), 2);
    assert.equal(exitCodeOf({ asked: 2, ...result }), 0);
  });

  it("refuses what the job could not run", () => {
    const file = "packages/core/test/a.test.ts";
    const refuses = (files, times) =>
      refusalOf({ files, times, exists: (name) => !name.includes("nope") });
    assert.equal(refuses([file, "scripts/quality/test/b.test.mjs"], 1), null);
    assert.match(refuses([], 1), /^no_test_file/u);
    for (const wrong of [
      "packages/core/src/a.ts",
      "--config=x.test.ts",
      "apps/../../x.test.ts",
      "/tmp/a.test.ts",
    ])
      assert.match(refuses([wrong], 1), /^not_a_test_file/u);
    for (const times of [0, 1.5, Number.NaN, MAXIMUM_TIMES + 1])
      assert.match(refuses([file], times), /^times_out_of_range/u);
    assert.match(refuses(["scripts/quality/test/nope.test.mjs"], 1), /^test_file_missing/u);
  });
});
