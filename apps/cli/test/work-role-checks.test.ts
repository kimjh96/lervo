import type { WorkLedger, WorkRecord } from "@lervo/repository-knowledge";
import type { RoleEvaluationCheck } from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import { INSTALLED_RUN_REASONS } from "../src/work-installed-reader.js";
import { TEST_RUN_REASONS } from "../src/work-tests-reader.js";
import { workRoleChecksText } from "../src/work-role-check-text.js";
import {
  judgeWorkRoleChecks,
  roleCheckSubject,
  WORK_ROLE_CHECK_REASONS,
  type WorkRoleCheckPorts,
} from "../src/work-role-checks.js";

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

/** A `done` that wrote its move. */
const DONE = { action: "done", written: true } as const;

const ROLE_CHECKS = [check("core.tests", "tests"), check("core.installed-run", "installed_app")];

function ports(overrides: Partial<WorkRoleCheckPorts> = {}): WorkRoleCheckPorts {
  return {
    roleOf: async (agentId) => (agentId === NOEL.agentId ? "core-engineer" : null),
    checksOf: async () => ROLE_CHECKS,
    installedRuns: async () => ({ runs: [], skipped: 0 }),
    holds: async () => true,
    testRuns: async () => ({ runs: [], skipped: 0 }),
    fullCommit: async (commit) => commit,
    ...overrides,
  };
}

describe("roleCheckSubject (ADR-0846)", () => {
  it("judges the worker's own result on its commit", () => {
    const work = record("pli_work", NOEL, null, WORK_COMMIT);
    expect(roleCheckSubject(ledgerOf(work), work, DONE)).toEqual({
      agentId: NOEL.agentId,
      itemId: "pli_work",
      commit: WORK_COMMIT,
    });
  });

  it("judges a verdict on the reviewed work's worker, on the commit the verdict names", () => {
    const work = record("pli_work", NOEL, null, WORK_COMMIT);
    const review = record("pli_review", BORA, "pli_work", FIX_COMMIT);
    expect(roleCheckSubject(ledgerOf(work, review), review, DONE)).toEqual({
      agentId: NOEL.agentId,
      itemId: "pli_work",
      commit: FIX_COMMIT,
    });
  });

  it("takes the reviewed work's commit when the verdict names none", () => {
    const work = record("pli_work", NOEL, null, WORK_COMMIT);
    const review = record("pli_review", BORA, "pli_work", null);
    expect(roleCheckSubject(ledgerOf(work, review), review, DONE)?.commit).toBe(WORK_COMMIT);
  });

  // pli_a15e2274: a move that is not a written done changes no result, so it judges nothing.
  it("judges nothing for a done that wrote nothing, or for any other move", () => {
    const work = record("pli_work", NOEL, null, WORK_COMMIT);
    const ledger = ledgerOf(work);
    expect(roleCheckSubject(ledger, work, { action: "done", written: false })).toBeNull();
    for (const action of ["return", "drop", "assign"])
      expect(roleCheckSubject(ledger, work, { action, written: true })).toBeNull();
  });

  it("judges nothing for a review of work not recorded", () => {
    const review = record("pli_review", BORA, "pli_gone", FIX_COMMIT);
    expect(roleCheckSubject(ledgerOf(review), review, DONE)).toBeNull();
  });
});

describe("judgeWorkRoleChecks (ADR-0846)", () => {
  it("reads recorded runs for tests and installed_app checks, each unrecorded here", async () => {
    const report = await judgeWorkRoleChecks(
      { agentId: NOEL.agentId, itemId: "pli_work", commit: WORK_COMMIT },
      ports(),
    );
    expect(report).toMatchObject({ roleId: "core-engineer", unread: null, commit: WORK_COMMIT });
    expect(report.checks.map(({ checkId, status, reason }) => [checkId, status, reason])).toEqual([
      ["core.tests", "unknown", TEST_RUN_REASONS.unrecorded],
      ["core.installed-run", "unknown", INSTALLED_RUN_REASONS.unrecorded],
    ]);
  });

  it("names an agent the project does not know, and a role that does not read, apart", async () => {
    const unknownAgent = await judgeWorkRoleChecks(
      { agentId: "agt_gone", itemId: "pli_work", commit: null },
      ports(),
    );
    expect(unknownAgent).toMatchObject({
      roleId: null,
      checks: [],
      unread: { reason: WORK_ROLE_CHECK_REASONS.agentUnknown, detail: null },
    });
    const unreadable = await judgeWorkRoleChecks(
      { agentId: NOEL.agentId, itemId: "pli_work", commit: null },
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
  it("counts each status and names why each check is unknown", async () => {
    const report = await judgeWorkRoleChecks(
      { agentId: NOEL.agentId, itemId: "pli_work", commit: WORK_COMMIT },
      ports(),
    );
    expect(workRoleChecksText(report)).toBe(
      [
        `Role checks of core-engineer for agt_noel at ${WORK_COMMIT.slice(0, 12)}: 0 passed, 0 failed, 2 unknown.`,
        "  unknown core.tests (tests): test_run_unrecorded",
        "  unknown core.installed-run (installed_app): installed_run_unrecorded",
        "",
      ].join("\n"),
    );
  });

  it("lists what a failed check failed on", () => {
    expect(
      workRoleChecksText({
        agentId: NOEL.agentId,
        itemId: "pli_work",
        commit: WORK_COMMIT,
        roleId: "core-engineer",
        unread: null,
        checks: [
          {
            ...check("core.tests", "tests"),
            status: "failed",
            reason: "tests_failed",
            evidence: [{ ref: "run:2", said: "Tests: failed" }],
          },
        ],
      }),
    ).toBe(
      [
        `Role checks of core-engineer for agt_noel at ${WORK_COMMIT.slice(0, 12)}: 0 passed, 1 failed, 0 unknown.`,
        "  failed core.tests (tests): tests_failed",
        "    Tests: failed run:2",
        "",
      ].join("\n"),
    );
  });

  it("says a role that was not read as unknown with its reason", async () => {
    const report = await judgeWorkRoleChecks(
      { agentId: "agt_gone", itemId: "pli_work", commit: null },
      ports(),
    );
    expect(workRoleChecksText(report)).toBe(
      "The checks of agt_gone's role with no commit are unknown: role_check_agent_unknown.\n",
    );
  });
});
