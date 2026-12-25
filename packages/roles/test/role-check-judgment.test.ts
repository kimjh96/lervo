import type { RoleEvaluationCheck } from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import { judgeRoleChecks, ROLE_CHECK_REASONS } from "../src/index.js";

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

describe("judgeRoleChecks (ADR-0846)", () => {
  it("judges each check in the role's order by the reader of its category", async () => {
    const evidence = [{ ref: "run:1", said: "Tests: passed" }];
    const judged = await judgeRoleChecks(
      [check("a.tests", "tests"), check("b.installed", "installed_app")],
      { tests: async () => ({ status: "passed", reason: "tests_passed", evidence }) },
    );
    expect(judged).toEqual([
      {
        checkId: "a.tests",
        category: "tests",
        method: "deterministic",
        requirement: "a.tests holds.",
        status: "passed",
        reason: "tests_passed",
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
    const evidence = [{ ref: "run:2", said: "Tests: failed" }];
    const [judged] = await judgeRoleChecks([check("a.tests", "tests")], {
      tests: async () => ({ status: "failed", reason: "tests_failed", evidence }),
    });
    expect(judged).toMatchObject({ status: "failed", reason: "tests_failed", evidence });
  });

  it("says a reader that fails is unknown with how it failed, never passed", async () => {
    const [judged] = await judgeRoleChecks([check("a.tests", "tests")], {
      tests: async () => {
        throw new Error("record unreadable");
      },
    });
    expect(judged).toMatchObject({
      status: "unknown",
      reason: ROLE_CHECK_REASONS.unreadable,
      detail: "record unreadable",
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
