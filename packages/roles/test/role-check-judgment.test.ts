import type { RoleEvaluationCheck } from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import {
  CI_RUN_REASONS,
  judgeRoleChecks,
  readingOfCheckRuns,
  ROLE_CHECK_REASONS,
  type CommitCheckRun,
} from "../src/index.js";

const check = (
  checkId: string,
  category: RoleEvaluationCheck["category"],
): RoleEvaluationCheck => ({
  checkId,
  category,
  method: "deterministic",
  requirement: `${checkId} holds.`,
  verificationSuiteId: null,
  evidenceRequired: true,
});

const run = (name: string, status: string, conclusion: string | null): CommitCheckRun => ({
  name,
  status,
  conclusion,
  url: `https://ci.example/${name}`,
});

describe("judgeRoleChecks (ADR-0846)", () => {
  it("judges each check in the role's order by the reader of its category", async () => {
    const evidence = [{ ref: "https://ci.example/1", said: "Tests: success" }];
    const judged = await judgeRoleChecks(
      [check("a.tests", "tests"), check("b.installed", "installed_app")],
      { tests: async () => ({ status: "passed", reason: CI_RUN_REASONS.passed, evidence }) },
    );
    expect(judged).toEqual([
      {
        checkId: "a.tests",
        category: "tests",
        method: "deterministic",
        requirement: "a.tests holds.",
        status: "passed",
        reason: CI_RUN_REASONS.passed,
        evidence,
      },
      {
        checkId: "b.installed",
        category: "installed_app",
        method: "deterministic",
        requirement: "b.installed holds.",
        status: "unknown",
        reason: ROLE_CHECK_REASONS.unread,
        evidence: [],
      },
    ]);
  });

  it("keeps a failed check failed with what it failed on", async () => {
    const evidence = [{ ref: "https://ci.example/2", said: "Tests: failure" }];
    const [judged] = await judgeRoleChecks([check("a.tests", "tests")], {
      tests: async () => ({ status: "failed", reason: CI_RUN_REASONS.failed, evidence }),
    });
    expect(judged).toMatchObject({ status: "failed", reason: CI_RUN_REASONS.failed, evidence });
  });

  it("says a reader that fails is unknown with how it failed, never passed", async () => {
    const [judged] = await judgeRoleChecks([check("a.tests", "tests")], {
      tests: async () => {
        throw new Error("gh: HTTP 422 No commit found");
      },
    });
    expect(judged).toMatchObject({
      status: "unknown",
      reason: ROLE_CHECK_REASONS.unreadable,
      detail: "gh: HTTP 422 No commit found",
      evidence: [],
    });
  });

  it.each(["passed", "failed"] as const)(
    "takes a %s that names no evidence as unknown",
    async (status) => {
      const [judged] = await judgeRoleChecks([check("a.tests", "tests")], {
        tests: async () => ({ status, reason: "said", evidence: [] }),
      });
      expect(judged).toMatchObject({
        status: "unknown",
        reason: ROLE_CHECK_REASONS.withoutEvidence,
      });
    },
  );
});

describe("readingOfCheckRuns (ADR-0846)", () => {
  it("passes only when every run completed with success, skipped, or neutral", () => {
    const runs = [
      run("Tests", "completed", "success"),
      run("Withdraw", "completed", "skipped"),
      run("Advice", "completed", "neutral"),
    ];
    expect(readingOfCheckRuns(runs)).toEqual({
      status: "passed",
      reason: CI_RUN_REASONS.passed,
      evidence: [
        { ref: "https://ci.example/Tests", said: "Tests: success" },
        { ref: "https://ci.example/Withdraw", said: "Withdraw: skipped" },
        { ref: "https://ci.example/Advice", said: "Advice: neutral" },
      ],
    });
  });

  it.each(["failure", "timed_out"])(
    "fails on a run that ended %s, while others still run, naming only the failed",
    (conclusion) => {
      const reading = readingOfCheckRuns([
        run("Lint", "completed", "success"),
        run("Tests", "completed", conclusion),
        run("Build", "in_progress", null),
      ]);
      expect(reading).toEqual({
        status: "failed",
        reason: CI_RUN_REASONS.failed,
        evidence: [{ ref: "https://ci.example/Tests", said: `Tests: ${conclusion}` }],
      });
    },
  );

  it("does not know while a run has not completed", () => {
    expect(
      readingOfCheckRuns([run("Lint", "completed", "success"), run("Tests", "queued", null)]),
    ).toEqual({
      status: "unknown",
      reason: CI_RUN_REASONS.running,
      evidence: [{ ref: "https://ci.example/Tests", said: "Tests: queued" }],
    });
  });

  it.each(["cancelled", "action_required", "stale", "startup_failure"])(
    "does not know a run that completed %s",
    (conclusion) => {
      const reading = readingOfCheckRuns([
        run("Lint", "completed", "success"),
        run("Tests", "completed", conclusion),
      ]);
      expect(reading).toMatchObject({ status: "unknown", reason: CI_RUN_REASONS.inconclusive });
      expect(reading.evidence).toEqual([
        { ref: "https://ci.example/Tests", said: `Tests: ${conclusion}` },
      ]);
    },
  );

  it("does not know a commit with no runs", () => {
    expect(readingOfCheckRuns([])).toEqual({
      status: "unknown",
      reason: CI_RUN_REASONS.none,
      evidence: [],
    });
  });
});
