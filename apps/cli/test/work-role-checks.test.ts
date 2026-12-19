import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { WorkLedger, WorkRecord } from "@lervo/repository-knowledge";
import { CI_RUN_REASONS, ROLE_CHECK_REASONS, type CommitCheckRun } from "@lervo/roles";
import type { RoleEvaluationCheck } from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import { workRoleChecksText } from "../src/work-role-check-text.js";
import {
  judgeWorkRoleChecks,
  roleCheckSubject,
  WORK_ROLE_CHECK_REASONS,
  workRoleCheckPorts,
  type WorkRoleCheckPorts,
} from "../src/work-role-checks.js";

const REPOSITORY_ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const NOEL = { kind: "agent", agentId: "agt_noel", workspaceId: "wsp_1" } as const;
const BORA = { kind: "agent", agentId: "agt_bora", workspaceId: "wsp_1" } as const;
const WORK_COMMIT = "a".repeat(40);
const FIX_COMMIT = "b".repeat(40);

/** A record with only what the subject reads: who did it, what it reviews, and its result. */
const record = (
  itemId: string,
  worker: WorkRecord["worker"],
  reviews: string | null,
  commit: string | null,
): WorkRecord =>
  ({
    itemId,
    worker,
    reviews,
    result: commit === null ? null : { commit, branch: null, verdict: null, messageDigest: null },
  }) as unknown as WorkRecord;

const ledgerOf = (...records: WorkRecord[]): WorkLedger =>
  ({ records: new Map(records.map((item) => [item.itemId, item])) }) as unknown as WorkLedger;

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

const ROLE_CHECKS = [check("core.ci-tests", "tests"), check("core.installed-run", "installed_app")];

function ports(overrides: Partial<WorkRoleCheckPorts> = {}): WorkRoleCheckPorts & {
  read: string[];
} {
  const read: string[] = [];
  return {
    read,
    roleOf: async (agentId) => (agentId === NOEL.agentId ? "core-engineer" : null),
    checksOf: async () => ROLE_CHECKS,
    checkRuns: async (commit): Promise<CommitCheckRun[]> => {
      read.push(commit);
      return [{ name: "Tests", status: "completed", conclusion: "success", url: "https://ci/1" }];
    },
    ...overrides,
  };
}

describe("roleCheckSubject (ADR-0846)", () => {
  it("judges the worker's own result on its commit", () => {
    const work = record("pli_work", NOEL, null, WORK_COMMIT);
    expect(roleCheckSubject(ledgerOf(work), work)).toEqual({
      agentId: NOEL.agentId,
      commit: WORK_COMMIT,
    });
  });

  it("judges a verdict on the reviewed work's worker, on the commit the verdict names", () => {
    const work = record("pli_work", NOEL, null, WORK_COMMIT);
    const review = record("pli_review", BORA, "pli_work", FIX_COMMIT);
    expect(roleCheckSubject(ledgerOf(work, review), review)).toEqual({
      agentId: NOEL.agentId,
      commit: FIX_COMMIT,
    });
  });

  it("takes the reviewed work's commit when the verdict names none", () => {
    const work = record("pli_work", NOEL, null, WORK_COMMIT);
    const review = record("pli_review", BORA, "pli_work", null);
    expect(roleCheckSubject(ledgerOf(work, review), review)?.commit).toBe(WORK_COMMIT);
  });

  it("judges nothing for a review of work not recorded", () => {
    const review = record("pli_review", BORA, "pli_gone", FIX_COMMIT);
    expect(roleCheckSubject(ledgerOf(review), review)).toBeNull();
  });
});

describe("judgeWorkRoleChecks (ADR-0846)", () => {
  it("reads the commit's CI for a tests check and leaves installed_app unknown as unread", async () => {
    const fake = ports();
    const report = await judgeWorkRoleChecks({ agentId: NOEL.agentId, commit: WORK_COMMIT }, fake);
    expect(fake.read).toEqual([WORK_COMMIT]);
    expect(report).toMatchObject({ roleId: "core-engineer", unread: null, commit: WORK_COMMIT });
    expect(report.checks.map(({ checkId, status, reason }) => [checkId, status, reason])).toEqual([
      ["core.ci-tests", "passed", CI_RUN_REASONS.passed],
      ["core.installed-run", "unknown", ROLE_CHECK_REASONS.unread],
    ]);
  });

  it("does not know a tests check of work with no commit, and asks CI nothing", async () => {
    const fake = ports();
    const report = await judgeWorkRoleChecks({ agentId: NOEL.agentId, commit: null }, fake);
    expect(fake.read).toEqual([]);
    expect(report.checks[0]).toMatchObject({
      status: "unknown",
      reason: ROLE_CHECK_REASONS.noCommit,
    });
  });

  it("says CI that cannot be read is unknown with how it failed", async () => {
    const fake = ports({
      checkRuns: async () => {
        throw new Error("gh timed out");
      },
    });
    const report = await judgeWorkRoleChecks({ agentId: NOEL.agentId, commit: WORK_COMMIT }, fake);
    expect(report.checks[0]).toMatchObject({
      status: "unknown",
      reason: ROLE_CHECK_REASONS.unreadable,
      detail: "gh timed out",
    });
  });

  it("names an agent the project does not know, and a role that does not read, apart", async () => {
    const unknownAgent = await judgeWorkRoleChecks({ agentId: "agt_gone", commit: null }, ports());
    expect(unknownAgent).toMatchObject({
      roleId: null,
      checks: [],
      unread: { reason: WORK_ROLE_CHECK_REASONS.agentUnknown, detail: null },
    });
    const unreadable = await judgeWorkRoleChecks(
      { agentId: NOEL.agentId, commit: null },
      ports({
        checksOf: async () => {
          throw new Error("role_not_found");
        },
      }),
    );
    expect(unreadable.unread).toEqual({
      reason: WORK_ROLE_CHECK_REASONS.roleUnreadable,
      detail: "role_not_found",
    });
  });
});

describe("workRoleChecksText (ADR-0846)", () => {
  it("counts each status and lists what a failed check failed on", async () => {
    const fake = ports({
      checkRuns: async () => [
        { name: "Lint", status: "completed", conclusion: "success", url: "https://ci/1" },
        { name: "Tests", status: "completed", conclusion: "failure", url: "https://ci/2" },
      ],
    });
    const report = await judgeWorkRoleChecks({ agentId: NOEL.agentId, commit: WORK_COMMIT }, fake);
    expect(workRoleChecksText(report)).toBe(
      [
        `Role checks of core-engineer for agt_noel at ${WORK_COMMIT.slice(0, 12)}: 0 passed, 1 failed, 1 unknown.`,
        "  failed core.ci-tests (tests): ci_failed",
        "    Tests: failure https://ci/2",
        "  unknown core.installed-run (installed_app): role_check_unread",
        "",
      ].join("\n"),
    );
  });

  it("says a role that was not read as unknown with its reason", async () => {
    const report = await judgeWorkRoleChecks({ agentId: "agt_gone", commit: null }, ports());
    expect(workRoleChecksText(report)).toBe(
      "The checks of agt_gone's role with no commit are unknown: role_check_agent_unknown.\n",
    );
  });
});

describe("the repository's code roles (ADR-0846)", () => {
  it.each(["core-engineer", "ade-engineer"])(
    "%s carries a tests check and an installed_app check",
    async (roleId) => {
      const checks = await workRoleCheckPorts(REPOSITORY_ROOT).checksOf(roleId);
      expect(checks.map((item) => item.category)).toEqual(
        expect.arrayContaining(["tests", "installed_app"]),
      );
    },
  );
});
