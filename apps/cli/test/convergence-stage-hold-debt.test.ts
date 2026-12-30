import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkforceAssignment } from "@lervo/agent-workforce";

import { readConvergenceStageHoldDebt } from "../src/convergence-stage-hold-debt.js";
import {
  knowledgeConvergenceAttentionItems,
  readKnowledgeConvergenceAttention,
} from "../src/knowledge-convergence-attention.js";
import { attributeOperatingAttention } from "../src/operating-attention-ownership.js";
import { attentionLervoDebt } from "../src/repository-health-lervo-debt.js";
import { parseTerminalHookIngress } from "../src/terminal-hook-input.js";
import { answerClaimHook } from "../src/write-claims.js";
import { claimFixture, type ClaimFixture } from "./conversation-claim-fixture.js";

/**
 * Convergence stages the workforce lists beside the real assignments, and the obligations the
 * canonical convergence events replay to.
 */
const stages = vi.hoisted(() => ({
  extra: [] as WorkforceAssignment[],
  rows: [] as unknown[],
  /** What the read of the assignments, or of the continuity facts, fails with. */
  assignmentsFail: null as Error | null,
  continuityFails: null as Error | null,
}));
vi.mock("@lervo/repository-knowledge-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lervo/repository-knowledge-runtime")>();
  return {
    ...actual,
    inspectConvergenceContinuity: async (
      ...input: Parameters<typeof actual.inspectConvergenceContinuity>
    ) => {
      if (stages.continuityFails !== null) throw stages.continuityFails;
      return await actual.inspectConvergenceContinuity(...input);
    },
  };
});
vi.mock("@lervo/repository-knowledge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lervo/repository-knowledge")>()),
  // Like the real read: the open obligation of one baseline, or null once it ended.
  replayOpenKnowledgeConvergenceObligation: (_events: unknown, baselineEventId: string) =>
    (stages.rows as ReturnType<typeof obligation>[]).find(
      (row) => row.baseline.eventId === baselineEventId && row.outcome === null,
    ) ?? null,
}));
vi.mock("@lervo/agent-workforce", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lervo/agent-workforce")>();
  return {
    ...actual,
    listAssignments: async (...input: Parameters<typeof actual.listAssignments>) => {
      if (stages.assignmentsFail !== null) throw stages.assignmentsFail;
      return [...(await actual.listAssignments(...input)), ...stages.extra];
    },
  };
});

let app: ClaimFixture;

beforeEach(async () => {
  stages.extra = [];
  stages.rows = [];
  stages.assignmentsFail = null;
  stages.continuityFails = null;
  app = await claimFixture();
}, 60_000);

afterEach(async () => {
  await app.cleanup();
});

const DAY = 24 * 60 * 60_000;

/** A knowledge convergence writer whose claim of `paths` has waited since `createdAt`. */
function waitingStage(paths: string[], createdAt: Date): WorkforceAssignment {
  return {
    assignmentId: `asn_${"7".repeat(24)}`,
    taskType: "knowledge.convergence.normalization_apply.0123456789abcdef01234567",
    status: "queued",
    accessMode: "write",
    expectedPaths: paths,
    lease: null,
    dependencyIds: [],
    convergence: {
      obligationId: "kob_held",
      baselineEventId: "evt_held",
      stage: "normalization_apply",
    },
    createdAt: createdAt.toISOString(),
    updatedAt: createdAt.toISOString(),
  } as unknown as WorkforceAssignment;
}

/** An obligation whose latest stage record is `state` for `failureCode`, settled at `at`. */
function obligation(
  at: Date,
  options: { stage?: string; state?: string; failureCode?: string | null; outcome?: boolean } = {},
) {
  return {
    baseline: { eventId: "evt_held", payload: { obligationId: "kob_held" } },
    latest: {
      payload: {
        obligationId: "kob_held",
        stage: options.stage ?? "normalization_apply",
        state: options.state ?? "waiting_authority",
        failureCode:
          options.failureCode === undefined ? "assignment_path_conflict" : options.failureCode,
        occurredAt: at.toISOString(),
      },
    },
    outcome: options.outcome === true ? { payload: { terminalState: "superseded" } } : null,
  };
}

/** The lead of `conversation` claims `path` in its worktree. */
async function claim(conversation: ClaimFixture["first"], path: string): Promise<void> {
  const parsed = parseTerminalHookIngress(
    JSON.stringify({
      hook_event_name: "PreToolUse",
      session_id: conversation.sessionId,
      tool_name: "Write",
      tool_input: { file_path: resolve(conversation.worktree, path), content: "x" },
      tool_use_id: "toolu_1",
      cwd: conversation.worktree,
    }),
  );
  if (parsed.event !== "PreToolUse") throw new Error("not a pre-tool input");
  expect(await answerClaimHook(parsed, "claude", conversation.worktree)).toBe("");
}

describe("a convergence stage a conversation holds", () => {
  it("is Lervo debt with its age and the holder's conversation after a day", async () => {
    const { first, repository } = app;
    await claim(first, "src/a.ts");
    const now = new Date();
    // The writer was created days ago; its current hold settled 25 hours ago.
    stages.extra = [waitingStage(["src/a.ts"], new Date(now.getTime() - 3 * DAY))];
    const settled = new Date(now.getTime() - DAY - 3_600_000);
    stages.rows = [obligation(settled)];

    const items = await readConvergenceStageHoldDebt(repository, now);
    expect(items).toEqual([
      expect.objectContaining({
        kind: "knowledge_convergence_continuity",
        state: "lervo_debt",
        findingCode: "convergence_stage_held",
        severity: "lervo_debt",
        detail: first.workspaceId,
        observedAt: settled.toISOString(),
        actionOwner: "host resident",
        requiresUserAction: false,
        blocking: false,
      }),
    ]);
    expect(items[0]!.instruction).toContain("normalization_apply has waited 25 hours");
    expect(attentionLervoDebt(items[0]!)).toMatchObject({ reason: "convergence_stage_held" });

    // The attention report carries it with the convergence items.
    const attention = await readKnowledgeConvergenceAttention(repository);
    expect(
      knowledgeConvergenceAttentionItems(attention).filter(
        (item) => "findingCode" in item && item.findingCode === "convergence_stage_held",
      ),
    ).toHaveLength(1);
  }, 60_000);

  it("is no debt within a day of its hold, after its obligation ended, when nothing overlaps, or while the gate is closed", async () => {
    const { first, repository } = app;
    await claim(first, "src/a.ts");
    const now = new Date();
    const old = new Date(now.getTime() - 2 * DAY);
    stages.extra = [waitingStage(["src/a.ts"], new Date(now.getTime() - 3 * DAY))];
    // The age counts from the hold's settlement, not the writer's creation.
    stages.rows = [obligation(new Date(now.getTime() - DAY + 60_000))];
    expect(await readConvergenceStageHoldDebt(repository, now)).toEqual([]);
    // A superseded or archived obligation, or one no longer waiting on a claim, holds nothing.
    for (const row of [
      obligation(old, { outcome: true }),
      obligation(old, { stage: "assessment" }),
      obligation(old, { state: "queued" }),
      obligation(old, { failureCode: "knowledge_provider_paused" }),
    ]) {
      stages.rows = [row];
      expect(await readConvergenceStageHoldDebt(repository, now)).toEqual([]);
    }

    stages.rows = [obligation(old)];
    stages.extra = [waitingStage(["docs/guide.md"], new Date(now.getTime() - 3 * DAY))];
    expect(await readConvergenceStageHoldDebt(repository, now)).toEqual([]);

    stages.extra = [waitingStage(["src/a.ts"], new Date(now.getTime() - 3 * DAY))];
    expect(await readConvergenceStageHoldDebt(repository, now)).toHaveLength(1);
    expect(
      await readConvergenceStageHoldDebt(repository, now, { LERVO_COORDINATION: "0" }),
    ).toEqual([]);
  }, 60_000);
});

describe("a part of the convergence report that does not read", () => {
  const unread = async (repository: string) =>
    knowledgeConvergenceAttentionItems(await readKnowledgeConvergenceAttention(repository)).filter(
      (item) => item.kind === "knowledge_convergence_continuity" && item.detail !== null,
    );
  const failure = (code?: string) =>
    Object.assign(new Error("too many open files, open '/private/place/asn_1.json'"), { code });

  it("says the held stages are unknown, never none", async () => {
    const { repository } = app;
    stages.assignmentsFail = failure("EMFILE");
    const items = await unread(repository);
    expect(items).toEqual([
      expect.objectContaining({
        itemId: "knowledge_convergence_continuity_convergence_stage_holds_unread",
        state: "observed",
        findingCode: "convergence_stage_holds_unread",
        severity: "attention",
        detail: "EMFILE",
        observedAt: null,
        requiresUserAction: false,
        blocking: false,
      }),
    ]);
    expect(items[0]!.instruction).toContain("unknown, not none");
    expect(items[0]!.instruction).not.toContain("/private/place");
    expect(attributeOperatingAttention(items[0]!, new Date()).attribution).toMatchObject({
      actor: "working agent",
      waitingSince: null,
      inspectCommand: "lervo application attention --json",
    });

    stages.assignmentsFail = null;
    expect(await unread(repository)).toEqual([]);
  }, 60_000);

  it("names the continuity facts apart from the held stages, each with its own cause", async () => {
    const { repository } = app;
    stages.assignmentsFail = failure("EMFILE");
    stages.continuityFails = failure();
    const items = await unread(repository);
    expect(items.map((item) => ("findingCode" in item ? item.findingCode : null))).toEqual([
      "convergence_stage_holds_unread",
      "convergence_continuity_unread",
    ]);
    expect(items[1]).toMatchObject({ detail: "convergence_source_read_failed" });
    expect(attributeOperatingAttention(items[1]!, new Date()).attribution).toMatchObject({
      inspectCommand: "lervo knowledge convergence doctor --json",
    });
  }, 60_000);
});
