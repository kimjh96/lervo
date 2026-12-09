// pli_4d81b213 at each call site of a turn's reconciliation: once its deadline passes, a read is
// given up and a write does not start, so the turn is reported unverified, never checked. The
// clock moves past the deadline as the step before each call site ends.
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { StopReconciliationStageId } from "@lervo/schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reconcileConversationTurn } from "../src/conversation-turn-reconciliation.js";
import {
  RECONCILIATION_DEADLINE_EXCEEDED,
  type ReconciliationStageTimer,
} from "../src/reconciliation-steps.js";
import { claimFixture, type ClaimFixture } from "./conversation-claim-fixture.js";

let app: ClaimFixture;

beforeEach(async () => {
  app = await claimFixture();
}, 60_000);

afterEach(async () => {
  vi.restoreAllMocks();
  await app.cleanup();
});

const DEADLINE_MS = 60_000;

/**
 * A stage timer that moves `performance.now()` past the deadline once the `occurrence`th run of
 * `after` ends, and lists every stage it timed.
 */
function deadlinePassingAfter(after: StopReconciliationStageId, occurrence = 1) {
  const realNow = performance.now.bind(performance);
  let skew = 0;
  vi.spyOn(performance, "now").mockImplementation(() => realNow() + skew);
  const timed: StopReconciliationStageId[] = [];
  const time: ReconciliationStageTimer = async (stage, operation) => {
    timed.push(stage);
    const result = await operation();
    if (stage === after && timed.filter((item) => item === stage).length === occurrence)
      skew = 2 * DEADLINE_MS;
    return result;
  };
  return { timed, time };
}

/** The second conversation's turn, which changed `src/b.ts` without a claim. */
async function turn(time: ReconciliationStageTimer) {
  const { second } = app;
  await writeFile(resolve(second.worktree, "src/b.ts"), "export const b = 1;\n");
  return reconcileConversationTurn({
    provider: "claude",
    providerSessionId: second.sessionId,
    workingDirectory: second.worktree,
    final: false,
    deadline: performance.now() + DEADLINE_MS,
    stages: time,
  });
}

describe("a turn's reconciliation step past its deadline", () => {
  it("runs every step in order while the deadline is ahead", async () => {
    const timed: StopReconciliationStageId[] = [];
    const result = await turn((stage, operation) => {
      timed.push(stage);
      return operation();
    });
    expect(result.reconciliation).toMatchObject({ status: "reconciled" });
    expect(timed).toEqual([
      "reconciliation_lookup",
      "reconciliation_refusals",
      "reconciliation_listing",
      "reconciliation_record",
      "reconciliation_record",
      "reconciliation_lease",
      "reconciliation_settlement",
    ]);
  });

  it.each([
    ["the refusals read", "reconciliation_lookup", 1, null],
    ["the workspace listing read", "reconciliation_refusals", 1, "deferred"],
    ["the store open write", "reconciliation_listing", 1, "deferred"],
    ["the change record write", "reconciliation_record", 1, "deferred"],
    ["the lease write", "reconciliation_record", 2, "deferred"],
  ] as const)(
    "does not start %s, and reports the turn unverified",
    async (_name, after, occurrence, status) => {
      const { timed, time } = deadlinePassingAfter(after, occurrence);
      const result = await turn(time);
      expect(result.blockReason).toContain(RECONCILIATION_DEADLINE_EXCEEDED);
      if (status === null) expect(result.reconciliation).toBeNull();
      else
        expect(result.reconciliation).toMatchObject({
          status,
          code: RECONCILIATION_DEADLINE_EXCEEDED,
        });
      // Nothing past the step before the deadline ran.
      expect(timed).toHaveLength(timed.lastIndexOf(after) + 1);
      expect(timed.filter((item) => item === after)).toHaveLength(occurrence);
    },
  );

  it("does not start the claim settlement write once the lease ends past the deadline", async () => {
    const { timed, time } = deadlinePassingAfter("reconciliation_lease");
    const result = await turn(time);
    expect(result.reconciliation).toMatchObject({ status: "reconciled" });
    expect(timed.at(-1)).toBe("reconciliation_lease");
    expect(timed).not.toContain("reconciliation_settlement");
  });

  it("gives up the workspace listing read when it outlives the deadline", async () => {
    const { second } = app;
    await writeFile(resolve(second.worktree, "src/b.ts"), "export const b = 1;\n");
    const result = await reconcileConversationTurn({
      provider: "claude",
      providerSessionId: second.sessionId,
      workingDirectory: second.worktree,
      final: false,
      deadline: performance.now() + 1_500,
      // Git never answers: the read is given up at the deadline, never waited for.
      reconciliationPorts: { changedPaths: () => new Promise(() => undefined) },
    });
    expect(result.reconciliation).toMatchObject({
      status: "deferred",
      code: RECONCILIATION_DEADLINE_EXCEEDED,
    });
    expect(result.blockReason).toContain(RECONCILIATION_DEADLINE_EXCEEDED);
  });
});
